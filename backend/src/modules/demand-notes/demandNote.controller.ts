import { Response } from 'express';
import { AuthRequest } from '../../core/middlewares/auth.middleware';
import DemandNote from './demandNote.schema';
import User from '../users/user.model';
import Item from '../items/item.model';
import { asyncHandler } from '../../core/utils/asyncHandler';
import { ApiError } from '../../core/utils/ApiError';
import { ApiResponse } from '../../core/utils/ApiResponse';
import cloudinary from '../../core/utils/cloudinary';
import { stringify } from 'csv-stringify/sync';
import { parseAndSanitizeCsv } from '../../utils/csv.util';
import mongoose from 'mongoose';
import { applyDemandQtyToWorkOrder } from './demandNote.helper';
import { DemandNoteService } from './demandNote.service';

const uploadToCloudinary = (buffer: Buffer, folder: string): Promise<any> => {
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      { folder: folder },
      (error: any, result: any) => {
        if (result) {
          resolve(result);
        } else {
          reject(error);
        }
      }
    );
    uploadStream.end(buffer);
  });
};
// Utility to generate next demand note number
const generateNextDemandNoteNumber = async () => {
  const date = new Date();
  const year = date.getFullYear().toString().substr(-2);
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const prefix = `DN-${year}${month}-`;
  
  const lastNote = await DemandNote.findOne({ demandNoteNumber: new RegExp(`^${prefix}`) })
    .sort({ demandNoteNumber: -1 })
    .limit(1);

  let sequence = 1;
  if (lastNote && lastNote.demandNoteNumber) {
    const lastSequence = parseInt(lastNote.demandNoteNumber.split('-')[2], 10);
    if (!isNaN(lastSequence)) {
      sequence = lastSequence + 1;
    }
  }

  return `${prefix}${sequence.toString().padStart(4, '0')}`;
};

export const createDemandNote = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user as any;
  const finalPackage = req.body.package || user.assignedPackage;
  const finalCircle = req.body.circle || user.assignedCircle;

  if (!finalPackage || !finalCircle) {
    throw new ApiError(400, 'User or Request must provide a specific Package and Circle.');
  }

  const demandNoteNumber = await generateNextDemandNoteNumber();
  let locationDrawingUrl = '';
  if (req.file) {
    const result = await uploadToCloudinary(req.file.buffer, 'demand_notes_drawings');
    locationDrawingUrl = result.secure_url;
  }

  // Parse items since they might be sent as a stringified JSON if FormData is used
  let items = req.body.items;
  if (typeof items === 'string') {
    try {
      items = JSON.parse(items);
    } catch (err) {
      items = [];
    }
  }

  const payload = {
    ...req.body,
    items,
    drawingNumbers: typeof req.body.drawingNumbers === 'string' ? (() => { try { return JSON.parse(req.body.drawingNumbers); } catch { return req.body.drawingNumbers.split(',').map((s: string) => s.trim()).filter(Boolean); } })() : (Array.isArray(req.body.drawingNumbers) ? req.body.drawingNumbers : String(req.body.drawingNumber || '').split(',').map((s: string) => s.trim()).filter(Boolean)),
    demandNoteNumber,
    createdBy: user._id,
    package: finalPackage,
    circle: finalCircle,
    ...(locationDrawingUrl && { locationDrawingUrl })
  };

  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const [demandNote] = await DemandNote.create([payload], { session });

    if (payload.workOrderId && payload.drawingNumber) {
      await applyDemandQtyToWorkOrder(payload.workOrderId, payload.drawingNumber, items, session, false);
    }

    // Auto-regularize any linked MIN extra items included in this new Demand Note
    let regularizeMinIds: string[] = [];
    if (typeof req.body.regularizeMinIds === 'string') {
      try {
        regularizeMinIds = JSON.parse(req.body.regularizeMinIds);
      } catch {
        regularizeMinIds = [];
      }
    } else if (Array.isArray(req.body.regularizeMinIds)) {
      regularizeMinIds = req.body.regularizeMinIds;
    }

    if (regularizeMinIds.length > 0 && Array.isArray(items)) {
      const { ContractorAssignment } = await import('../contractors/contractorAssignment.schema');
      const mins = await ContractorAssignment.find({ _id: { $in: regularizeMinIds } }).session(session);
      for (const minDoc of mins) {
        let changed = false;
        minDoc.lineItems = (minDoc.lineItems || []).map((li: any) => {
          const extra = Number(li.extraQty || 0);
          const reg = Number(li.demandRegularizedQty || 0);
          const unreg = extra - reg;
          if (!li.isExtra || unreg <= 0) return li;

          const matchedDnItem = items.find((di: any) =>
            (li.itemId && di.itemId && String(li.itemId) === String(di.itemId)) ||
            (li.tempCode && di.tempCode && String(li.tempCode) === String(di.tempCode))
          );
          if (!matchedDnItem || Number(matchedDnItem.demandQty || 0) <= 0) return li;

          changed = true;
          const base = typeof li.toObject === 'function' ? li.toObject() : { ...li };
          return {
            ...base,
            demandQty: (Number(li.demandQty) || 0) + unreg,
            demandRegularizedQty: extra,
            regularizedDemandNoteNumber: demandNote.demandNoteNumber,
            regularizedDemandNoteId: demandNote._id,
          };
        });

        if (changed) {
          const stillPending = (minDoc.lineItems || []).some(
            (li: any) => li.isExtra && (Number(li.extraQty || 0) - Number(li.demandRegularizedQty || 0)) > 0
          );
          minDoc.extraRegularizationStatus = stillPending ? 'Partially Regularized' : 'Regularized';
          minDoc.extraRegularizedAt = new Date();
          minDoc.extraRegularizedBy = user._id;
          minDoc.extraRegularizationRemarks = `Regularized via Demand Note ${demandNote.demandNoteNumber}`;
          const linked = Array.isArray(minDoc.linkedDemandNotes) ? [...minDoc.linkedDemandNotes] : [];
          if (!linked.includes(demandNote.demandNoteNumber)) linked.push(demandNote.demandNoteNumber);
          minDoc.linkedDemandNotes = linked;
          await minDoc.save({ session });
        }
      }
    }

    await session.commitTransaction();
    session.endSession();

    res.status(201).json(new ApiResponse(201, { demandNote }, 'Demand Note created successfully'));
  } catch (error: any) {
    await session.abortTransaction();
    session.endSession();
    throw new ApiError(error.statusCode || 500, error.message || 'Failed to create demand note');
  }
});

// Endpoint to fetch real-time constraints for a specific item in the context of the user's package and circle
export const getContextData = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user as any;
  const { itemId, contractorId, contractorName, activity, description, tempCode, loaSrNo } = req.query;
  console.log('--- GET CONTEXT DATA ---', req.query);

  const pkg = req.query.package || user?.assignedPackage;
  const circle = req.query.circle || user?.assignedCircle;
  const excludeDemandNoteId = req.query.excludeDemandNoteId;

  let item = itemId ? await Item.findById(itemId) : null;
  if (!item && tempCode) {
    item = await Item.findOne({ 'dynamicData.tempCode': String(tempCode).trim(), isDeleted: false });
  }
  if (!item && loaSrNo) {
    item = await Item.findOne({
      $or: [
        { 'dynamicData.sku': String(loaSrNo).trim() },
        { 'dynamicData.loaSerialNo': String(loaSrNo).trim() },
        { 'dynamicData.loaSerialNumber': String(loaSrNo).trim() }
      ],
      isDeleted: false
    });
  }

  // Resolve contractor ID and filter
  let resolvedContractorId = contractorId;
  if (!resolvedContractorId && contractorName) {
    const assignment = await mongoose.model('ContractorAssignment').findOne({
      contractorFarmName: new RegExp(`^${String(contractorName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
    }).lean() as any;
    if (assignment && assignment.contractorId) {
      resolvedContractorId = assignment.contractorId.toString();
    }
  }

  const cIdStr = resolvedContractorId ? String(resolvedContractorId).trim() : '';
  const cIdObj = mongoose.Types.ObjectId.isValid(cIdStr) ? new mongoose.Types.ObjectId(cIdStr) : cIdStr;
  const contractorFilter = cIdStr ? { $in: [cIdStr, cIdObj] } : undefined;

  let pkgRegex: RegExp | undefined = undefined;
  if (pkg && pkg !== 'All Packages' && pkg !== 'All' && pkg !== 'all') {
    let flexiblePkg = String(pkg).replace(/\s+/g, ' ').trim();
    flexiblePkg = flexiblePkg.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
    flexiblePkg = flexiblePkg.replace(/(\\s|\s)+/g, '\\s*');
    flexiblePkg = flexiblePkg.replace(/\\([()[\]{}|\/?.*+^$])/g, '\\s*\\$1\\s*');
    pkgRegex = new RegExp(`^\\s*${flexiblePkg}\\s*$`, 'i');
  }

  const circleFilter = (circle && circle !== 'All Circles' && circle !== 'All' && circle !== 'all') ? String(circle) : undefined;

  // 1. Fetch ItemSummary for central stock & BOM
  let summary: any = null;
  if (item?._id) {
    const summaryQuery: any = { itemId: item._id };
    if (circleFilter) summaryQuery.circle = { $regex: new RegExp(`^${circleFilter}$`, 'i') };
    if (pkgRegex) summaryQuery.package = { $regex: pkgRegex };
    summary = await mongoose.model('ItemSummary').findOne(summaryQuery).lean();
    if (!summary) {
      summary = await mongoose.model('ItemSummary').findOne({ itemId: item._id }).lean();
    }
  }

  // 2. Fetch Work Order for this contractor to get WO Qty, Rate, GST, Circle LOA, BOM Qty
  let woItem: any = null;
  if (contractorFilter) {
    const woQuery: any = { contractorId: contractorFilter };
    if (pkgRegex) woQuery.package = { $regex: pkgRegex };
    if (circleFilter) woQuery.circle = { $regex: new RegExp(`^${circleFilter}$`, 'i') };
    const workOrders = await mongoose.model('ContractorWorkOrder').find(woQuery).lean() as any[];

    for (const wo of workOrders) {
      for (const wi of wo.items || []) {
        const matches = (item?._id && wi.itemId && String(wi.itemId) === String(item._id)) ||
                        (!item?._id && tempCode && wi.tempCode && String(wi.tempCode).trim().toLowerCase() === String(tempCode).trim().toLowerCase()) ||
                        (!item?._id && !tempCode && loaSrNo && wi.loaSrNo && String(wi.loaSrNo).trim().toLowerCase() === String(loaSrNo).trim().toLowerCase());
        if (matches) {
          woItem = wi;
          break;
        }
      }
      if (woItem) break;
    }
  }

  // 3. Calculate Store Issued Quantity from ContractorAssignment (MIN / Store Issue)
  let storeIssuedQty = 0;
  if (contractorFilter) {
    const assignments = await mongoose.model('ContractorAssignment').find({
      contractorId: contractorFilter,
      status: { $ne: 'Cancelled' }
    }).lean() as any[];

    assignments.forEach(asg => {
      asg.lineItems?.forEach((li: any) => {
        const matches = (item?._id && li.itemId && String(li.itemId) === String(item._id)) ||
                        (!item?._id && tempCode && li.tempCode && String(li.tempCode).trim().toLowerCase() === String(tempCode).trim().toLowerCase()) ||
                        (!item?._id && !tempCode && loaSrNo && (li.loaSrNo || li.loaSerialNo) && String(li.loaSrNo || li.loaSerialNo).trim().toLowerCase() === String(loaSrNo).trim().toLowerCase());
        if (matches) {
          storeIssuedQty += (Number(li.quantity) || 0);
        }
      });
    });
  }

  // Also check past demand notes for THIS contractor
  let pastDemandQty = 0;
  const dnQuery: any = { status: { $in: ['Draft', 'Pending PM Approval', 'Pending PD Approval', 'Approved', 'Fulfilled'] } };
  if (excludeDemandNoteId) {
    dnQuery._id = { $ne: excludeDemandNoteId };
  }
  if (pkgRegex) dnQuery.package = { $regex: pkgRegex };
  if (circleFilter) dnQuery.circle = circleFilter;

  const contractorConds: any[] = [];
  if (contractorFilter) contractorConds.push({ contractorId: contractorFilter });
  if (contractorName) {
    contractorConds.push({ contractorName: new RegExp(`^${String(contractorName).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
  }

  if (contractorConds.length > 0) {
    dnQuery.$or = contractorConds;
  } else {
    // If no contractor is specified, do not sum up arbitrary other contractors
    dnQuery._id = { $in: [] };
  }

  const pastDemandNotes = await DemandNote.find(dnQuery).lean();

  for (const dn of pastDemandNotes) {
    for (const dnItem of dn.items || []) {
      const matches = (item?._id && dnItem.itemId && String(dnItem.itemId) === String(item._id)) ||
                      (!item?._id && tempCode && dnItem.tempCode && String(dnItem.tempCode).trim().toLowerCase() === String(tempCode).trim().toLowerCase()) ||
                      (!item?._id && !tempCode && loaSrNo && ((dnItem as any).loaSrNo || (dnItem as any).loaSerialNo) && String((dnItem as any).loaSrNo || (dnItem as any).loaSerialNo).trim().toLowerCase() === String(loaSrNo).trim().toLowerCase());
      if (matches) {
        pastDemandQty += dnItem.demandQty || 0;
      }
    }
  }
  const alreadyIssuedQty = Math.max(storeIssuedQty, pastDemandQty);

  // 4. Calculate Stock Balance in store
  let stockBal = 0;
  let transferFromOther = 0;
  let transferToOther = 0;

  // Get initial stock from dynamicData.stockLocations if available
  let initialStock = 0;
  if (item?.dynamicData?.stockLocations && Array.isArray(item.dynamicData.stockLocations)) {
    const loc = item.dynamicData.stockLocations.find((l: any) => l.circle && circleFilter && String(l.circle).trim().toLowerCase() === String(circleFilter).trim().toLowerCase());
    if (loc) {
      initialStock = Number(loc.quantity || 0);
    }
  }
  
  if (initialStock === 0 && item?.dynamicData) {
    initialStock = Number(item.dynamicData.stockBal || item.dynamicData.stockBalance || item.dynamicData.stock || item.dynamicData.quantity || 0);
  }

  if (summary) {
    const act = summary.actQty || 0;
    const tin = summary.transferInQty || 0;
    const tout = summary.transferOutQty || 0;
    const iss = summary.issuedQty || 0;
    const ret = summary.returnedQty || 0;
    
    // Some systems store initial stock in actQty. If actQty is 0, we fallback to initialStock.
    const baseStock = act > 0 ? act : initialStock;
    
    stockBal = Math.max(0, baseStock + tin + ret - iss - tout);
    transferFromOther = tin;
    transferToOther = tout;
  } else {
    stockBal = Math.max(0, initialStock);
  }

  // 5. Calculate JMC and WIP Quantities based on contractor, package, circle and item match
  let jmcQty = 0;
  let wipQty = 0;
  let wipRequiredQty = 0;

  if (contractorFilter) {
    const regQuery: any = { contractorId: contractorFilter, status: { $ne: 'Rejected' } };
    if (pkgRegex) regQuery.package = { $regex: pkgRegex };
    if (circleFilter) regQuery.circle = { $regex: new RegExp(`^${circleFilter}$`, 'i') };

    const normAct = (s: any) => String(s || '').replace(/\s+/g, '').toLowerCase();
    const cleanStr = (s: any) => String(s || '').trim().toLowerCase();
    const reqItemId = item?._id ? String(item._id) : (itemId ? String(itemId) : '');
    const reqTemp = cleanStr(tempCode || item?.dynamicData?.tempCode);
    const reqLoa = cleanStr(loaSrNo || item?.dynamicData?.sku || item?.dynamicData?.loaSerialNo || item?.dynamicData?.loaSrNo);
    const reqAct = normAct(activity || item?.dynamicData?.activity);

    const matchChild = (child: any) => {
      const cItemId = child.itemId ? String(child.itemId) : '';
      const cTemp = cleanStr(child.tempCode);
      const cLoa = cleanStr(child.loaSerialNo || child.loaSrNo);
      const cAct = normAct(child.activity);

      const itemMatches = (reqItemId && cItemId && reqItemId === cItemId) ||
                          (reqTemp && cTemp && reqTemp === cTemp) ||
                          (reqLoa && cLoa && reqLoa === cLoa);

      const actMatches = !reqAct || !cAct || reqAct === cAct;
      return itemMatches && actMatches;
    };

    const jmcRegisters = await mongoose.model('JmcRegister').find(regQuery).lean() as any[];
    jmcRegisters.forEach((jmc: any) => {
      jmc.items?.forEach((jmcItem: any) => {
        if (matchChild(jmcItem)) {
          const qty = Number(jmcItem.approvedQty) || Number(jmcItem.claimedQty) || Number(jmcItem.quantity) || 0;
          jmcQty += qty;
        }
      });
    });

    const wipRegisters = await mongoose.model('WipRegister').find(regQuery).lean() as any[];
    wipRegisters.forEach((wip: any) => {
      wip.items?.forEach((wipItem: any) => {
        if (matchChild(wipItem)) {
          const qty = Number(wipItem.approvedQty) || Number(wipItem.claimedQty) || Number(wipItem.quantity) || 0;
          wipQty += qty;
        }
      });
    });

    const wipRequiredRegisters = await mongoose.model('WipRequiredRegister').find(regQuery).lean() as any[];
    wipRequiredRegisters.forEach((wipReq: any) => {
      wipReq.items?.forEach((wipReqItem: any) => {
        if (matchChild(wipReqItem)) {
          const qty = Number(wipReqItem.approvedQty) || Number(wipReqItem.claimedQty) || Number(wipReqItem.quantity) || 0;
          wipRequiredQty += qty;
        }
      });
    });
  }

  // 6. Compute commercial and master fields
  let derivedCircleLoaQty = 0;
  let derivedBomQty = 0;
  if (circleFilter && item?.dynamicData) {
     const cleanCircle = String(circleFilter).toLowerCase().replace(/\s+/g, '');
     const cKey = cleanCircle + 'LoaQuantity';
     if (item.dynamicData[cKey]) derivedCircleLoaQty = Number(item.dynamicData[cKey]);
     
     const bKey = cleanCircle + 'BomQuantity';
     if (item.dynamicData[bKey]) derivedBomQty = Number(item.dynamicData[bKey]);
  }

  const circleLoaQty = Number(woItem?.circleLoaQty || summary?.loaQty || derivedCircleLoaQty || item?.dynamicData?.circleLoaQty || item?.dynamicData?.loaQuantity || 0);
  const totalPackageLoaQty = Number(item?.dynamicData?.totalPackageLoaQty || item?.dynamicData?.totalLoaQty || item?.dynamicData?.loaQuantity || 0);
  const woQty = Number(woItem?.woQty || 0);
  const bomQty = Number(woItem?.circleBomQty || summary?.bomQty || derivedBomQty || item?.dynamicData?.circleBomQty || item?.dynamicData?.bomQuantity || 0);
  const contractorErectionRate = Number(woItem?.contractorErectionRate || item?.dynamicData?.contractorErectionRate || item?.dynamicData?.rate || item?.dynamicData?.erectionRateWithGst || 0);
  const amount = Number(woItem?.amount || (woQty * contractorErectionRate) || 0);
  const gstType = woItem?.gstType || item?.dynamicData?.gstType || 'Intra State';
  const gstAmount = Number(woItem?.gstAmount || (amount * 0.18) || 0);
  const totalAmount = Number(woItem?.totalAmount || (amount + gstAmount) || 0);

  res.status(200).json(new ApiResponse(200, {
    itemDescription: item?.dynamicData?.itemDescription || item?.dynamicData?.description || item?.description || description || '',
    unit: item?.dynamicData?.unit || item?.dynamicData?.uom || woItem?.unit || '',
    circleLoaQty,
    totalPackageLoaQty,
    woQty,
    bomQty,
    contractorErectionRate,
    amount,
    gstType,
    gstAmount,
    totalAmount,
    stockBal: Number(stockBal.toFixed(3)),
    alreadyIssuedQty: Number(alreadyIssuedQty.toFixed(3)),
    transferFromOther: Number(transferFromOther.toFixed(3)),
    transferToOther: Number(transferToOther.toFixed(3)),
    jmcQty: Number(jmcQty.toFixed(3)),
    wipQty: Number(wipQty.toFixed(3)),
    wipRequiredQty: Number(wipRequiredQty.toFixed(3))
  }, 'Context data fetched'));
});

// Endpoint to fetch real-time constraints for MULTIPLE items in a single request (Batch API)
export const getContextDataBatch = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user as any;
  const { contractorId, contractorName, excludeDemandNoteId, items: requestedItems } = req.body;
  const pkg = req.body.package || user?.assignedPackage;
  const circle = req.body.circle || user?.assignedCircle;

  if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
    return res.status(200).json(new ApiResponse(200, [], 'No items provided'));
  }

  // 1. Resolve Contractor
  let resolvedContractorId = contractorId;
  if (!resolvedContractorId && contractorName) {
    const assignment = await mongoose.model('ContractorAssignment').findOne({
      contractorFarmName: new RegExp(`^${String(contractorName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
    }).lean() as any;
    if (assignment && assignment.contractorId) resolvedContractorId = assignment.contractorId.toString();
  }
  const cIdStr = resolvedContractorId ? String(resolvedContractorId).trim() : '';
  const cIdObj = mongoose.Types.ObjectId.isValid(cIdStr) ? new mongoose.Types.ObjectId(cIdStr) : cIdStr;
  const contractorFilter = cIdStr ? { $in: [cIdStr, cIdObj] } : undefined;

  let pkgRegex: RegExp | undefined = undefined;
  if (pkg && pkg !== 'All Packages' && pkg !== 'All' && pkg !== 'all') {
    let flexiblePkg = String(pkg).replace(/\s+/g, ' ').trim().replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&').replace(/(\\s|\s)+/g, '\\s*').replace(/\\([()[\]{}|\/?.*+^$])/g, '\\s*\\$1\\s*');
    pkgRegex = new RegExp(`^\\s*${flexiblePkg}\\s*$`, 'i');
  }
  const circleFilter = (circle && circle !== 'All Circles' && circle !== 'All' && circle !== 'all') ? String(circle) : undefined;

  // 2. Fetch all required bulk data IN ONCE
  const itemIds = requestedItems.filter(i => i.itemId).map(i => i.itemId);
  const itemsDocs = itemIds.length > 0 ? await Item.find({ _id: { $in: itemIds } }).lean() : [];
  
  const missingItemIdReqs = requestedItems.filter(i => !i.itemId);
  if (missingItemIdReqs.length > 0) {
     const orCond = missingItemIdReqs.map(i => {
       if (i.tempCode) return { 'dynamicData.tempCode': String(i.tempCode).trim() };
       if (i.loaSrNo) return { $or: [{ 'dynamicData.sku': String(i.loaSrNo).trim() }, { 'dynamicData.loaSerialNo': String(i.loaSrNo).trim() }, { 'dynamicData.loaSerialNumber': String(i.loaSrNo).trim() }] };
       return null;
     }).filter((x: any) => x !== null) as any[];
     if (orCond.length > 0) {
       const extraItems = await Item.find({ $or: orCond, isDeleted: false }).lean();
       itemsDocs.push(...extraItems);
     }
  }

  const itemsDocsIds = itemsDocs.map(i => i._id);
  const summaryQuery: any = { itemId: { $in: itemsDocsIds } };
  if (circleFilter) summaryQuery.circle = { $regex: new RegExp(`^${circleFilter}$`, 'i') };
  if (pkgRegex) summaryQuery.package = { $regex: pkgRegex };
  const summaries = await mongoose.model('ItemSummary').find(summaryQuery).lean() as any[];
  const allSummaries = await mongoose.model('ItemSummary').find({ itemId: { $in: itemsDocsIds } }).lean() as any[];

  let workOrders: any[] = [];
  if (contractorFilter) {
    const woQuery: any = { contractorId: contractorFilter };
    if (pkgRegex) woQuery.package = { $regex: pkgRegex };
    if (circleFilter) woQuery.circle = { $regex: new RegExp(`^${circleFilter}$`, 'i') };
    workOrders = await mongoose.model('ContractorWorkOrder').find(woQuery).lean();
  }

  let assignments: any[] = [];
  if (contractorFilter) {
    assignments = await mongoose.model('ContractorAssignment').find({ contractorId: contractorFilter, status: { $ne: 'Cancelled' } }).lean();
  }

  const dnQuery: any = { status: { $in: ['Draft', 'Pending PM Approval', 'Pending PD Approval', 'Approved', 'Fulfilled'] } };
  if (excludeDemandNoteId) dnQuery._id = { $ne: excludeDemandNoteId };
  if (pkgRegex) dnQuery.package = { $regex: pkgRegex };
  if (circleFilter) dnQuery.circle = circleFilter;

  const batchContractorConds: any[] = [];
  if (contractorFilter) batchContractorConds.push({ contractorId: contractorFilter });
  if (contractorName) {
    batchContractorConds.push({ contractorName: new RegExp(`^${String(contractorName).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
  }

  if (batchContractorConds.length > 0) {
    dnQuery.$or = batchContractorConds;
  } else {
    dnQuery._id = { $in: [] };
  }

  const pastDemandNotes = await DemandNote.find(dnQuery).lean();

  let jmcRegisters: any[] = [];
  let wipRegisters: any[] = [];
  let wipRequiredRegisters: any[] = [];
  if (contractorFilter) {
    const regQuery: any = { contractorId: contractorFilter, status: { $ne: 'Rejected' } };
    if (pkgRegex) regQuery.package = { $regex: pkgRegex };
    if (circleFilter) regQuery.circle = { $regex: new RegExp(`^${circleFilter}$`, 'i') };
    jmcRegisters = await mongoose.model('JmcRegister').find(regQuery).lean();
    wipRegisters = await mongoose.model('WipRegister').find(regQuery).lean();
    wipRequiredRegisters = await mongoose.model('WipRequiredRegister').find(regQuery).lean();
  }

  const normAct = (s: any) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const cleanStr = (s: any) => String(s || '').trim().toLowerCase();

  // 3. Process each requested item
  const results = requestedItems.map(reqItem => {
     let item = reqItem.itemId ? itemsDocs.find(i => String(i._id) === String(reqItem.itemId)) : null;
     if (!item && reqItem.tempCode) {
       item = itemsDocs.find(i => i.dynamicData?.tempCode === String(reqItem.tempCode).trim());
     }
     if (!item && reqItem.loaSrNo) {
       const l = String(reqItem.loaSrNo).trim();
       item = itemsDocs.find(i => i.dynamicData?.sku === l || i.dynamicData?.loaSerialNo === l || i.dynamicData?.loaSerialNumber === l);
     }

     const reqItemId = item?._id ? String(item._id) : (reqItem.itemId ? String(reqItem.itemId) : '');
     const reqTemp = cleanStr(reqItem.tempCode || item?.dynamicData?.tempCode);
     const reqLoa = cleanStr(reqItem.loaSrNo || item?.dynamicData?.sku || item?.dynamicData?.loaSerialNo || item?.dynamicData?.loaSrNo);
     const reqAct = normAct(reqItem.activity || item?.dynamicData?.activity);

     const matchLogic = (child: any) => {
       const cItemId = child.itemId ? String(child.itemId) : '';
       const cTemp = cleanStr(child.tempCode);
       const cLoa = cleanStr(child.loaSerialNo || child.loaSrNo);
       const cAct = normAct(child.activity);

       const itemMatches = (reqItemId && cItemId && reqItemId === cItemId) ||
                           (reqTemp && cTemp && reqTemp === cTemp) ||
                           (reqLoa && cLoa && reqLoa === cLoa);

       const actMatches = !reqAct || !cAct || reqAct === cAct;
       return itemMatches && actMatches;
     };

     let summary = item?._id ? summaries.find(s => String(s.itemId) === String(item._id)) : null;
     if (!summary && item?._id) summary = allSummaries.find(s => String(s.itemId) === String(item._id));

     let woItem: any = null;
     for (const wo of workOrders) {
       for (const wi of wo.items || []) {
         if (matchLogic(wi)) { woItem = wi; break; }
       }
       if (woItem) break;
     }

     let storeIssuedQty = 0;
     assignments.forEach(asg => {
       asg.lineItems?.forEach((li: any) => {
         if (matchLogic(li)) storeIssuedQty += (Number(li.quantity) || 0);
       });
     });

     let pastDemandQty = 0;
     for (const dn of pastDemandNotes) {
       for (const dnItem of dn.items || []) {
         if (matchLogic(dnItem)) pastDemandQty += dnItem.demandQty || 0;
       }
     }
     const alreadyIssuedQty = Math.max(storeIssuedQty, pastDemandQty);

     let stockBal = 0;
     let transferFromOther = 0;
     let transferToOther = 0;
     let initialStock = 0;
     if (item?.dynamicData?.stockLocations && Array.isArray(item.dynamicData.stockLocations)) {
       const loc = item.dynamicData.stockLocations.find((l: any) => l.circle && circleFilter && String(l.circle).trim().toLowerCase() === String(circleFilter).trim().toLowerCase());
       if (loc) initialStock = Number(loc.quantity || 0);
     }
     if (initialStock === 0 && item?.dynamicData) {
       initialStock = Number(item.dynamicData.stockBal || item.dynamicData.stockBalance || item.dynamicData.stock || item.dynamicData.quantity || 0);
     }
     if (summary) {
       const act = summary.actQty || 0;
       const tin = summary.transferInQty || 0;
       const tout = summary.transferOutQty || 0;
       const iss = summary.issuedQty || 0;
       const ret = summary.returnedQty || 0;
       const baseStock = act > 0 ? act : initialStock;
       stockBal = Math.max(0, baseStock + tin + ret - iss - tout);
       transferFromOther = tin;
       transferToOther = tout;
     } else {
       stockBal = Math.max(0, initialStock);
     }

     let jmcQty = 0;
     let wipQty = 0;
     let wipRequiredQty = 0;
     
     jmcRegisters.forEach(reg => {
       reg.items?.forEach((i: any) => { if (matchLogic(i)) jmcQty += (Number(i.approvedQty) || Number(i.claimedQty) || Number(i.quantity) || 0); });
     });
     wipRegisters.forEach(reg => {
       reg.items?.forEach((i: any) => { if (matchLogic(i)) wipQty += (Number(i.approvedQty) || Number(i.claimedQty) || Number(i.quantity) || 0); });
     });
     wipRequiredRegisters.forEach(reg => {
       reg.items?.forEach((i: any) => { if (matchLogic(i)) wipRequiredQty += (Number(i.approvedQty) || Number(i.claimedQty) || Number(i.quantity) || 0); });
     });

     let derivedCircleLoaQty = 0;
     let derivedBomQty = 0;
     if (circleFilter && item?.dynamicData) {
        const cleanCircle = String(circleFilter).toLowerCase().replace(/\s+/g, '');
        const cKey = cleanCircle + 'LoaQuantity';
        if (item.dynamicData[cKey]) derivedCircleLoaQty = Number(item.dynamicData[cKey]);
        const bKey = cleanCircle + 'BomQuantity';
        if (item.dynamicData[bKey]) derivedBomQty = Number(item.dynamicData[bKey]);
     }

     const circleLoaQty = Number(woItem?.circleLoaQty || summary?.loaQty || derivedCircleLoaQty || item?.dynamicData?.circleLoaQty || item?.dynamicData?.loaQuantity || 0);
     const totalPackageLoaQty = Number(item?.dynamicData?.totalPackageLoaQty || item?.dynamicData?.totalLoaQty || item?.dynamicData?.loaQuantity || 0);
     const woQty = Number(woItem?.woQty || 0);
     const bomQty = Number(woItem?.circleBomQty || summary?.bomQty || derivedBomQty || item?.dynamicData?.circleBomQty || item?.dynamicData?.bomQuantity || 0);
     const contractorErectionRate = Number(woItem?.contractorErectionRate || item?.dynamicData?.contractorErectionRate || item?.dynamicData?.rate || item?.dynamicData?.erectionRateWithGst || 0);
     const amount = Number(woItem?.amount || (woQty * contractorErectionRate) || 0);
     const gstType = woItem?.gstType || item?.dynamicData?.gstType || 'Intra State';
     const gstAmount = Number(woItem?.gstAmount || (amount * 0.18) || 0);
     const totalAmount = Number(woItem?.totalAmount || (amount + gstAmount) || 0);

     return {
        _reqIndex: reqItem._reqIndex,
        itemDescription: item?.dynamicData?.itemDescription || item?.dynamicData?.description || item?.description || reqItem.description || '',
        unit: item?.dynamicData?.unit || item?.dynamicData?.uom || woItem?.unit || '',
        circleLoaQty,
        totalPackageLoaQty,
        woQty,
        bomQty,
        contractorErectionRate,
        amount,
        gstType,
        gstAmount,
        totalAmount,
        stockBal: Number(stockBal.toFixed(3)),
        alreadyIssuedQty: Number(alreadyIssuedQty.toFixed(3)),
        transferFromOther: Number(transferFromOther.toFixed(3)),
        transferToOther: Number(transferToOther.toFixed(3)),
        jmcQty: Number(jmcQty.toFixed(3)),
        wipQty: Number(wipQty.toFixed(3)),
        wipRequiredQty: Number(wipRequiredQty.toFixed(3))
     };
  });

  res.status(200).json(new ApiResponse(200, results, 'Batch context data fetched'));
});

export const getDemandNotes = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user as any;
  const filter: any = {};
  const { status, tab } = req.query as { status?: string; tab?: string };

  const roleName = user.role?.name?.trim();
  // If user is not an admin, restrict to their assigned areas
  if (roleName === 'Site Manager' || roleName === 'Store Manager' || roleName === 'Project Manager' || roleName === 'Project Director') {
    const escapeRegex = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (user.assignedPackage && user.assignedPackage.trim()) {
      let flexiblePkg = String(user.assignedPackage).replace(/\s+/g, ' ').trim();
      flexiblePkg = flexiblePkg.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
      flexiblePkg = flexiblePkg.replace(/(\\s|\s)+/g, '\\s*');
      flexiblePkg = flexiblePkg.replace(/\\([()[\]{}|\/?.*+^$])/g, '\\s*\\$1\\s*');
      filter.package = { $regex: new RegExp(`^\\s*${flexiblePkg}\\s*$`, 'i') };
    }
    // For Store Managers with subcircle: auth middleware overrides assignedCircle
    // to the subcircle value. We need the original DB circle for DN filtering.
    if (roleName === 'Store Manager' && user.assignedSubcircle && user.assignedSubcircle.trim()) {
      const rawUser = await User.findById(user._id).select('assignedCircle').lean();
      const originalCircle = rawUser?.assignedCircle || '';
      if (originalCircle.trim()) {
        filter.circle = { $regex: new RegExp(`^\\s*${escapeRegex(originalCircle.trim())}\\s*$`, 'i') };
      }
      filter.subcircle = { $regex: new RegExp(`^\\s*${escapeRegex(user.assignedSubcircle.trim())}\\s*$`, 'i') };
    } else {
      // PM and Site Manager: use assignedCircle directly (not overridden for these roles)
      if (user.assignedCircle && user.assignedCircle.trim()) {
        filter.circle = { $regex: new RegExp(`^\\s*${escapeRegex(user.assignedCircle.trim())}\\s*$`, 'i') };
      }
    }
  }

  // Filter based on explicit status or tab query
  if (status) {
    filter.status = status;
  } else if (tab === 'Pending') {
    if (roleName === 'Project Manager') {
      filter.status = { $in: ['Pending PM Approval', 'Pending Approval'] };
    } else if (roleName === 'Project Director') {
      filter.status = 'Pending PD Approval';
    }
  } else if (tab === 'history' || tab === 'approved') {
    if (roleName === 'Project Manager') {
      filter.status = { $in: ['Pending PD Approval', 'Approved', 'Fulfilled', 'Rejected'] };
    } else if (roleName === 'Project Director') {
      filter.status = { $in: ['Approved', 'Fulfilled', 'Rejected'] };
    }
  } else if (tab === 'all') {
    // Return all demand notes within scope
  } else if (roleName === 'Store Manager') {
    filter.status = { $in: ['Approved', 'Fulfilled'] };
  }

  const demandNotes = await DemandNote.find(filter)
    .populate('createdBy', 'firstName lastName email')
    .populate('pmApprovedBy', 'firstName lastName email')
    .populate('pdApprovedBy', 'firstName lastName email')
    .sort({ createdAt: -1 });
    
  res.status(200).json(new ApiResponse(200, { demandNotes }, 'Demand Notes fetched'));
});

export const getDemandNoteById = asyncHandler(async (req: AuthRequest, res: Response) => {
  const demandNote = await DemandNote.findById(req.params.id)
    .populate('createdBy', 'firstName lastName email')
    .populate('pmApprovedBy', 'firstName lastName email')
    .populate('pdApprovedBy', 'firstName lastName email')
    .populate('rejectedBy', 'firstName lastName email')
    .populate('revokedBy', 'firstName lastName email')
    .populate('cancelledBy', 'firstName lastName email');
    
  if (!demandNote) {
    throw new ApiError(404, 'Demand Note not found');
  }
  res.status(200).json(new ApiResponse(200, { demandNote }, 'Demand Note fetched'));
});

export const updateDemandNote = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user as any;
  
  // Site managers can only edit if Draft or Pending Approval
  const existing = await DemandNote.findById(req.params.id);
  if (!existing) throw new ApiError(404, 'Demand Note not found');
  
  if (user.role?.name === 'Site Manager' && !['Draft', 'Pending Approval', 'Pending PM Approval', 'Revision Required'].includes(existing.status)) {
    throw new ApiError(403, 'Cannot edit an approved or pending PD demand note.');
  }

  // Prevent changing package/circle by dropping from payload
  const updateData = { ...req.body };
  delete updateData.package;
  delete updateData.circle;
  delete updateData.demandNoteNumber;
  delete updateData.createdBy;

  if (existing.status === 'Revision Required') {
    if (updateData.status !== 'Draft') {
      updateData.status = 'Pending PM Approval';
    }
    updateData.pmApprovedBy = undefined;
    updateData.pmApprovedAt = undefined;
    updateData.pmApprovalRemarks = undefined;
    updateData.pdApprovedBy = undefined;
    updateData.pdApprovedAt = undefined;
  }

  if (typeof updateData.items === 'string') {
    try {
      updateData.items = JSON.parse(updateData.items);
    } catch (e) {
      throw new ApiError(400, 'Invalid items format');
    }
  }

  if (req.file) {
    const { uploadToCloudinary } = require('../../core/utils/cloudinary');
    const result = await uploadToCloudinary(req.file.buffer, 'demand_notes_drawings');
    updateData.locationDrawingUrl = result.secure_url;
  }

  if (updateData.status === 'Pending PD Approval' && existing.status !== 'Pending PD Approval') {
    updateData.pmApprovedBy = user._id;
    updateData.pmApprovedAt = new Date();
  }
  
  if (updateData.status === 'Approved' && existing.status !== 'Approved') {
    updateData.pdApprovedBy = user._id;
    updateData.pdApprovedAt = new Date();
  }

  if (['Rejected', 'Cancelled'].includes(updateData.status) && !['Rejected', 'Cancelled'].includes(existing.status)) {
    updateData.rejectedBy = user._id;
    updateData.rejectedAt = new Date();
  }

  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    if (existing.workOrderId && existing.drawingNumber) {
      // If status is transitioning to Rejected, revert entirely.
      if (updateData.status === 'Rejected' && existing.status !== 'Rejected') {
        await applyDemandQtyToWorkOrder(existing.workOrderId, existing.drawingNumber, existing.items, session, true);
      } 
      // If items changed and we aren't rejecting, revert old, apply new
      else if (updateData.items && !['Rejected', 'Cancelled'].includes(updateData.status)) {
        await applyDemandQtyToWorkOrder(existing.workOrderId, existing.drawingNumber, existing.items, session, true);
        const newDrawing = updateData.drawingNumber || existing.drawingNumber;
        await applyDemandQtyToWorkOrder(existing.workOrderId, newDrawing, updateData.items, session, false);
      }
    }

    const demandNote = await DemandNote.findByIdAndUpdate(req.params.id, updateData, { returnDocument: 'after', session });
    
    await session.commitTransaction();
    session.endSession();

    res.status(200).json(new ApiResponse(200, { demandNote }, 'Demand Note updated successfully'));
  } catch (error: any) {
    await session.abortTransaction();
    session.endSession();
    throw new ApiError(error.statusCode || 500, error.message || 'Failed to update demand note');
  }
});

export const deleteDemandNote = asyncHandler(async (req: AuthRequest, res: Response) => {
  const existing = await DemandNote.findById(req.params.id);
  if (!existing) throw new ApiError(404, 'Demand Note not found');

  if ((existing.status as string) !== 'Draft' && (existing.status as string) !== 'Pending Approval' && (existing.status as string) !== 'Pending PM Approval') {
    throw new ApiError(403, 'Only Draft or Pending Demand Notes can be deleted.');
  }

  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    if (existing.workOrderId && existing.drawingNumber) {
      await applyDemandQtyToWorkOrder(existing.workOrderId, existing.drawingNumber, existing.items, session, true);
    }

    await existing.deleteOne({ session });
    
    await session.commitTransaction();
    session.endSession();

    res.status(200).json(new ApiResponse(200, {}, 'Demand Note deleted successfully'));
  } catch (error: any) {
    await session.abortTransaction();
    session.endSession();
    throw new ApiError(error.statusCode || 500, error.message || 'Failed to delete demand note');
  }
});

export const downloadSampleCSV = asyncHandler(async (req: AuthRequest, res: Response) => {
  const sampleData = [{
    DemandNoteNumber: 'DN-00001',
    Package: 'Package A',
    Circle: 'Circle X',
    ContractorName: 'ABC Construction',
    Division: 'Div 1',
    SubDivision: 'SubDiv A',
    Location: 'Site 1',
    Remarks: 'Sample import',
    Status: 'Draft',
    ItemName: 'Sample Item',
    ItemDescription: 'A sample item description',
    Activity: 'Erection',
    TempCode: 'TC-123',
    LoaSrNo: 'LOA-1',
    Unit: 'Nos',
    TotalPackageLoaQty: 100,
    CircleLoaQty: 50,
    CircleBomQty: 40,
    LoaQty: 10,
    WoQty: 10,
    BomQty: 10,
    AlreadyIssuedQty: 0,
    ContractorErectionRate: 15.5,
    Amount: 155,
    GSTType: 'Intra State',
    GSTAmount: 18,
    TotalAmount: 173,
    TransferFromOther: 0,
    TransferToOther: 0,
    StockBal: 100,
    JmcQty: 0,
    WipQty: 0,
    WipRequiredQty: 0,
    MiscellaneousQty: 0,
    DemandQty: 5,
    BalBomQty: 5
  }];

  const csvString = stringify(sampleData, { header: true });
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename=demand_note_sample.csv');
  res.status(200).send(csvString);
});

export const importDemandNotes = asyncHandler(async (req: AuthRequest, res: Response) => {
  if (!req.file) throw new ApiError(400, 'No CSV file uploaded');
  const user = req.user as any;
  const parser = parseAndSanitizeCsv(req.file.buffer);

  const rows: any[] = [];
  const tempCodes = new Set<string>();
  const loaSerialNos = new Set<string>();
  const itemNames = new Set<string>();

  for await (const r of parser) {
    const row = r as any;
    const nRow: any = {};
    for (const key of Object.keys(row)) {
      nRow[key.toLowerCase().replace(/[^a-z0-9]/g, '')] = row[key];
    }
    rows.push(nRow);
    
    if (nRow['tempcode']) tempCodes.add(nRow['tempcode']);
    if (nRow['loasrno']) loaSerialNos.add(nRow['loasrno']);
    if (nRow['loaserialno']) loaSerialNos.add(nRow['loaserialno']);
    if (nRow['serialno']) loaSerialNos.add(nRow['serialno']);
    if (nRow['itemname']) itemNames.add(nRow['itemname']);
  }

  const orConditions: any[] = [];
  if (tempCodes.size > 0) orConditions.push({ 'dynamicData.tempCode': { $in: Array.from(tempCodes) } });
  if (loaSerialNos.size > 0) {
    const serials = Array.from(loaSerialNos);
    orConditions.push({ 'dynamicData.loaSerialNo': { $in: serials } });
    orConditions.push({ 'dynamicData.loaSerialNumber': { $in: serials } });
    orConditions.push({ 'dynamicData.sku': { $in: serials } });
  }
  if (itemNames.size > 0) orConditions.push({ 'dynamicData.name': { $in: Array.from(itemNames) } });

  const existingItems = orConditions.length > 0 ? await Item.find({ $or: orConditions }) : [];
  
  const findItemInMemory = (tCode?: string, lSerial?: string, name?: string) => {
    if (tCode) {
      const found = existingItems.find((i: any) => i.dynamicData?.tempCode === tCode);
      if (found) return found;
    }
    if (lSerial) {
      const found = existingItems.find((i: any) => 
        i.dynamicData?.loaSerialNo === lSerial || 
        i.dynamicData?.loaSerialNumber === lSerial || 
        i.dynamicData?.sku === lSerial
      );
      if (found) return found;
    }
    if (name) {
      const found = existingItems.find((i: any) => i.dynamicData?.name === name);
      if (found) return found;
    }
    return null;
  };

  const dnMap: Record<string, any> = {};

  for (const row of rows) {
    const dnNumber = row['demandnotenumber'];
    if (!dnNumber) continue;

    if (!dnMap[dnNumber]) {
      dnMap[dnNumber] = {
        demandNoteNumber: dnNumber,
        createdBy: user._id,
        package: row['package'] || '',
        circle: row['circle'] || '',
        contractorName: row['contractorname'] || '',
        division: row['division'] || '',
        subDivision: row['subdivision'] || '',
        location: row['location'] || '',
        remarks: row['remarks'] || '',
        status: row['status'] || 'Draft',
        items: []
      };
    }

    const itemName = row['itemname'];
    const tempCode = row['tempcode'] || '';
    const loaSrNo = row['loasrno'] || row['loaserialno'] || row['serialno'] || '';

    if (itemName) {
      const item = findItemInMemory(tempCode, loaSrNo, itemName);
      const itemId = item ? item._id : undefined;

      dnMap[dnNumber].items.push({
        itemId,
        itemName,
        itemDescription: row['itemdescription'] || row['description'] || '',
        activity: row['activity'] || '',
        tempCode,
        loaSrNo,
        unit: row['unit'] || '',
        totalPackageLoaQty: Number(row['totalpackageloaqty'] || 0),
        circleLoaQty: Number(row['circleloaqty'] || 0),
        circleBomQty: Number(row['circlebomqty'] || 0),
        loaQty: Number(row['loaqty'] || 0),
        woQty: Number(row['woqty'] || 0),
        bomQty: Number(row['bomqty'] || 0),
        alreadyIssuedQty: Number(row['alreadyissuedqty'] || 0),
        contractorErectionRate: Number(row['contractorerectionrate'] || 0),
        amount: Number(row['amount'] || 0),
        gstType: row['gsttype'] || '',
        gstAmount: Number(row['gstamount'] || 0),
        totalAmount: Number(row['totalamount'] || 0),
        transferFromOther: Number(row['transferfromother'] || 0),
        transferToOther: Number(row['transfertoother'] || 0),
        stockBal: Number(row['stockbal'] || 0),
        jmcQty: Number(row['jmcqty'] || 0),
        wipQty: Number(row['wipqty'] || 0),
        wipRequiredQty: Number(row['wiprequiredqty'] || 0),
        miscellaneousQty: Number(row['miscellaneousqty'] || 0),
        demandQty: Number(row['demandqty'] || 0),
        balBomQty: Number(row['balbomqty'] || 0)
      });
    }
  }

  const dnNumbers = Object.keys(dnMap);
  const existingDNs = await DemandNote.find({ demandNoteNumber: { $in: dnNumbers } });

  let successCount = 0;
  const errors: any[] = [];
  
  // Pass 1: Validate existing records
  for (const dnNumber of dnNumbers) {
    const dnData = dnMap[dnNumber];
    if (!dnData.package || !dnData.circle) {
      errors.push(`Demand Note ${dnNumber} is missing required Package or Circle.`);
    }
    
    const existing = existingDNs.find(d => d.demandNoteNumber === dnNumber);
    if (existing) {
      errors.push(`Demand Note ${dnNumber} already exists.`);
    }
  }

  if (errors.length > 0) {
    return res.status(400).json(
      new ApiResponse(400, { errors }, 'Import failed due to row errors. No data was imported.')
    );
  }

  // Pass 2: Save Data
  for (const dnNumber of dnNumbers) {
    try {
      const dnData = dnMap[dnNumber];
      await DemandNote.create([dnData]);
      successCount++;
    } catch (err: any) {
      console.error(`Failed to import Demand Note ${dnNumber}:`, err);
    }
  }

  res.status(200).json(new ApiResponse(200, { successCount, errors }, 'Import processed'));
});


export const revokeDemandNote = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user as any;
  const { correctionRemarks } = req.body;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const demandNote = await DemandNoteService.revokeDemandNote(id, user, correctionRemarks);
  res.status(200).json(new ApiResponse(200, { demandNote }, 'Demand Note revoked and sent back for revision successfully.'));
});

export const cancelDemandNote = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user as any;
  const { cancellationRemarks } = req.body;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const demandNote = await DemandNoteService.cancelDemandNote(id, user, cancellationRemarks);
  res.status(200).json(new ApiResponse(200, { demandNote }, 'Demand Note cancelled and voided successfully.'));
});

export const getDemandNoteIssuanceStatus = asyncHandler(async (req: AuthRequest, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const result = await DemandNoteService.getIssuanceStatus(id);
  res.status(200).json(new ApiResponse(200, result, 'Issuance status fetched successfully.'));
});
