import { Request, Response } from 'express';
import { asyncHandler } from '../../core/utils/asyncHandler';
import { ApiError } from '../../core/utils/ApiError';
import { ApiResponse } from '../../core/utils/ApiResponse';
import { DI } from './di.schema';
import { parseAndSanitizeCsv } from '../../utils/csv.util';
import { parse } from 'csv-parse/sync';
import { PurchaseOrder } from '../purchases/purchaseOrder.schema';
import { Pr } from '../purchases/pr.schema';
import mongoose from 'mongoose';
import { SummaryService } from '../reports/summary/summary.service';
import Item from '../items/item.model';
import { DocumentRelation } from '../../core/document-engine/relations/documentRelation.schema';
import { PurchaseInvoice } from '../purchases/purchaseInvoice.schema';
import { StoreInwardEntry } from '../store/storeInwardEntry.schema';
import { AllocationService } from '../../core/document-engine/allocation/allocation.service';
import { validateLineItemsUnit } from '../../utils/itemValidation.util';

async function getDiLifecycleState(di: any) {
  const [invoices, inwards] = await Promise.all([
    PurchaseInvoice.find({ diNumber: di.diNumber }).lean(),
    StoreInwardEntry.find({ diId: di._id }).lean()
  ]);

  const hasDownstream = invoices.length > 0 || inwards.length > 0;
  if (!hasDownstream) return { state: 'Draft', invoicesCount: 0, inwardsCount: 0, itemBilledMap: new Map() };

  const itemBilledMap = new Map();
  
  for (const inv of invoices) {
    for (const li of (inv as any).lineItems || []) {
      const id = li.itemId?.toString();
      if (id) {
        itemBilledMap.set(id, (itemBilledMap.get(id) || 0) + (li.quantity || 0));
      }
    }
  }

  let allFullyBilled = true;
  if (!di.lineItems || di.lineItems.length === 0) {
    allFullyBilled = false;
  } else {
    for (const li of di.lineItems) {
      const id = li.itemId?.toString();
      const billed = id ? itemBilledMap.get(id) || 0 : 0;
      if (billed < (li.quantity || 0)) {
        allFullyBilled = false;
        break;
      }
    }
  }

  return {
    state: allFullyBilled ? 'FULLY_INVOICED' : 'PARTIALLY_INVOICED',
    invoicesCount: invoices.length,
    inwardsCount: inwards.length,
    itemBilledMap
  };
}

export const createDI = asyncHandler(async (req: Request, res: Response) => {
  const data = req.body;

  // Parse lineItems if they come as string from multipart/form-data
  let parsedLineItems = data.lineItems || [];
  if (typeof parsedLineItems === 'string') {
    try {
      parsedLineItems = JSON.parse(parsedLineItems);
    } catch (e) {
      parsedLineItems = [];
    }
  }

  // Initialize MHROV tracking fields for new line items
  if (Array.isArray(parsedLineItems)) {
    parsedLineItems = parsedLineItems.map((li: any) => ({
      ...li,
      mhrovDoneQty: 0,
      pendingMhrovQty: Number(li.quantity || 0),
      mhrovStatus: 'PENDING'
    }));
  }

  // Process attachments
  const files = req.files as { [fieldname: string]: Express.Multer.File[] };
  const diLetterCopyUrl = files?.['diLetterCopyUrl']?.[0]?.filename ? `/uploads/dis/${files['diLetterCopyUrl'][0].filename}` : undefined;
  const inspectionReportCopyUrl = files?.['inspectionReportCopyUrl']?.[0]?.filename ? `/uploads/dis/${files['inspectionReportCopyUrl'][0].filename}` : undefined;
  
  // Auto-populate unit from Master Item if unit is missing
  const itemIdsToFetch = parsedLineItems.filter((li: any) => li.itemId && !li.unit).map((li: any) => li.itemId);
  if (itemIdsToFetch.length > 0) {
    const fetchedItems = await Item.find({ _id: { $in: itemIdsToFetch } });
    for (const li of parsedLineItems) {
      if (li.itemId && !li.unit) {
        const found = fetchedItems.find((it: any) => it._id.toString() === li.itemId.toString());
        if (found?.dynamicData) {
          li.unit = found.dynamicData.unit || 
                    found.dynamicData.Unit || 
                    found.dynamicData.uom || 
                    found.dynamicData.UOM || 
                    found.dynamicData.unitName || 
                    found.dynamicData['Unit Name'] || 
                    found.dynamicData.unitOfMeasurement || 
                    found.dynamicData['Unit of Measurement'] || 
                    '';
        }
      }
    }
  }

  const diData = {
    ...data,
    lineItems: parsedLineItems,
    diLetterCopyUrl,
    inspectionReportCopyUrl
  };
  
  // Validate units against Master Item List
  const validation = await validateLineItemsUnit(parsedLineItems);
  if (!validation.isValid) {
    throw new ApiError(400, validation.message);
  }

  // Basic validation
  if (!diData.diNumber || !diData.lineItems || diData.lineItems.length === 0) {
    throw new ApiError(400, 'DI Number and Line Items are required');
  }

  // Check if DI number already exists
  const existingDI = await DI.findOne({ diNumber: diData.diNumber });
  if (existingDI) {
    throw new ApiError(400, 'DI Number already exists');
  }

  // If purchaseOrderId is provided, look it up to populate missing fields
  if (diData.purchaseOrderId) {
    const po = await PurchaseOrder.findOne({ _id: diData.purchaseOrderId, isDeleted: { $ne: true } });
    if (po) {
      if (!diData.vendorName) diData.vendorName = po.vendorName;
      if (!diData.poNumber) diData.poNumber = po.purchaseOrderNumber;
    }
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const [newDI] = await DI.create([diData], { session });

    // Update Item Summary (diQty)
    for (const item of newDI.lineItems) {
      if (!item.itemId) continue;
      await SummaryService.updateSummary({
        itemId: item.itemId.toString(),
        circle: item.circle || newDI.circle,
        package: item.package || newDI.package,
        increments: { diQty: item.quantity },
        session
      });
    }

    await session.commitTransaction();
    session.endSession();

    res.status(201).json(
      new ApiResponse(201, newDI, 'DI Registered Successfully')
    );
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    throw error;
  }
});

export const getDIs = asyncHandler(async (req: Request, res: Response) => {
  const { purchaseOrderId, status, diNumber, startDate, endDate, search } = req.query;
  const page = parseInt(req.query.page as string) || 1;
  const limit = parseInt(req.query.limit as string) || 50;
  const skip = (page - 1) * limit;

  const user = (req as any).user;
  const filter: any = {};
  
  if (purchaseOrderId) filter.purchaseOrderId = purchaseOrderId;
  if (status) filter.status = status;

  if (user && user.role?.name !== 'Admin' && user.role?.name !== 'Super Admin' && !user.role?.permissions?.includes('*')) {
    if (user.assignedPackage) filter.package = user.assignedPackage;
    if (user.assignedCircle) filter.circle = user.assignedCircle;
  }

  // Exact or regex match for diNumber
  if (diNumber) {
    filter.diNumber = { $regex: diNumber as string, $options: 'i' };
  }

  // Date range filter
  if (startDate || endDate) {
    filter.date = {};
    if (startDate) {
      filter.date.$gte = new Date(startDate as string);
    }
    if (endDate) {
      const end = new Date(endDate as string);
      end.setHours(23, 59, 59, 999);
      filter.date.$lte = end;
    }
  }

  // Search matches diNumber, poNumber, or vendorName
  if (search) {
    const searchRegex = { $regex: search as string, $options: 'i' };
    filter.$or = [
      { diNumber: searchRegex },
      { poNumber: searchRegex },
      { vendorName: searchRegex }
    ];
  }

  const isPaginated = req.query.page !== undefined;

  if (isPaginated) {
    const [dis, total] = await Promise.all([
      DI.find(filter)
        .populate('purchaseOrderId', 'purchaseOrderNumber vendorName')
        .sort({ createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      DI.countDocuments(filter)
    ]);

    const enhancedDIs = await Promise.all(dis.map(async (diObj: any) => {
       const totalOrdered = diObj.lineItems?.reduce((sum: number, item: any) => sum + (Number(item.quantity) || 0), 0) || 0;
       
       const childRelations = await DocumentRelation.find({ sourceDocument: diObj._id, targetModule: 'PurchaseInvoice' }).lean();
       const piIds = childRelations.map((r: any) => r.targetDocument);
       const pis = await PurchaseInvoice.find({ _id: { $in: piIds } }).select('invoiceNumber status amount').lean();
       
       const allocations = await AllocationService.getDiAllocation(diObj._id.toString());
       const remainingMap = new Map();
       allocations.forEach((a: any) => remainingMap.set(a.lineId, a.remainingQuantity));
       
       let calculatedRemaining = 0;
       diObj.lineItems?.forEach((item: any) => {
         const rem = remainingMap.get(item._id.toString());
         calculatedRemaining += (rem !== undefined ? rem : (Number(item.quantity) || 0));
       });
       
       const totalConsumed = totalOrdered - calculatedRemaining;
       const progressPercent = totalOrdered > 0 ? Math.round((totalConsumed / totalOrdered) * 100) : 0;
       
       let totalMhrovDone = 0;
       diObj.lineItems?.forEach((item: any) => {
         totalMhrovDone += (Number(item.mhrovDoneQty) || 0);
       });
       const mhrovProgressPercent = totalOrdered > 0 ? Math.round((totalMhrovDone / totalOrdered) * 100) : 0;
       
       return {
         ...diObj,
         progressPercent,
         mhrovProgressPercent,
         childInvoices: pis
       };
    }));

    res.status(200).json(
      new ApiResponse(200, {
        dis: enhancedDIs,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        }
      }, 'DIs fetched successfully')
    );
  } else {
    const dis = await DI.find(filter)
      .populate('purchaseOrderId', 'purchaseOrderNumber vendorName')
      .sort({ createdAt: 1 })
      .lean();

    const enhancedDIs = await Promise.all(dis.map(async (diObj: any) => {
       const totalOrdered = diObj.lineItems?.reduce((sum: number, item: any) => sum + (Number(item.quantity) || 0), 0) || 0;
       
       const childRelations = await DocumentRelation.find({ sourceDocument: diObj._id, targetModule: 'PurchaseInvoice' }).lean();
       const piIds = childRelations.map((r: any) => r.targetDocument);
       const pis = await PurchaseInvoice.find({ _id: { $in: piIds } }).select('invoiceNumber status amount').lean();
       
       const allocations = await AllocationService.getDiAllocation(diObj._id.toString());
       const remainingMap = new Map();
       allocations.forEach((a: any) => remainingMap.set(a.lineId, a.remainingQuantity));
       
       let calculatedRemaining = 0;
       diObj.lineItems?.forEach((item: any) => {
         const rem = remainingMap.get(item._id.toString());
         calculatedRemaining += (rem !== undefined ? rem : (Number(item.quantity) || 0));
       });
       
       const totalConsumed = totalOrdered - calculatedRemaining;
       const progressPercent = totalOrdered > 0 ? Math.round((totalConsumed / totalOrdered) * 100) : 0;
       
       let totalMhrovDone = 0;
       diObj.lineItems?.forEach((item: any) => {
         totalMhrovDone += (Number(item.mhrovDoneQty) || 0);
       });
       const mhrovProgressPercent = totalOrdered > 0 ? Math.round((totalMhrovDone / totalOrdered) * 100) : 0;
       
       return {
         ...diObj,
         progressPercent,
         mhrovProgressPercent,
         childInvoices: pis
       };
    }));

    res.status(200).json(
      new ApiResponse(200, {
        dis: enhancedDIs
      }, 'DIs fetched successfully')
    );
  }
});

export const getDIInsights = asyncHandler(async (req: Request, res: Response) => {
  const [statusAggregation, matchingDIsForInsights, totalActiveDIs] = await Promise.all([
    DI.aggregate([
      { $match: {} }, // Global insights
      { $group: { _id: "$status", count: { $sum: 1 } } }
    ]),
    DI.find({}).select('_id diNumber lineItems.quantity').lean(),
    DI.countDocuments({})
  ]);
  
  const globalStatusCounts = statusAggregation.reduce((acc, curr) => {
    acc[curr._id] = curr.count;
    return acc;
  }, {});

  const diIds = matchingDIsForInsights.map((d: any) => d._id);
  const globalPIs = await PurchaseInvoice.find({ 'lineItems.diId': { $in: diIds } }).select('lineItems').lean();
  
  let globalTotalOrdered = 0;
  let globalTotalConsumed = 0;
  
  const diFulfillmentMap = new Map<string, { ordered: number, consumed: number, diNumber: string }>();

  matchingDIsForInsights.forEach((d: any) => {
     const ordered = d.lineItems?.reduce((s: number, i: any) => s + (Number(i.quantity) || 0), 0) || 0;
     globalTotalOrdered += ordered;
     diFulfillmentMap.set(d._id.toString(), { ordered, consumed: 0, diNumber: d.diNumber });
  });

  globalPIs.forEach(pi => {
     pi.lineItems?.forEach((line: any) => {
        if (line.diId) {
           const diIdStr = line.diId.toString();
           if (diFulfillmentMap.has(diIdStr)) {
              const qty = Number(line.quantity) || Number(line.invoiceQuantity) || 0;
              globalTotalConsumed += qty;
              const stats = diFulfillmentMap.get(diIdStr)!;
              stats.consumed += qty;
           }
        }
     });
  });

  const globalOverallProgress = globalTotalOrdered > 0 ? Math.round((globalTotalConsumed / globalTotalOrdered) * 100) : 0;
  
  const globalBarData = Array.from(diFulfillmentMap.values())
    .map(stats => ({
      name: stats.diNumber,
      Fulfillment: stats.ordered > 0 ? Math.round((stats.consumed / stats.ordered) * 100) : 0
    }))
    .sort((a, b) => b.Fulfillment - a.Fulfillment)
    .slice(0, 15);

  res.status(200).json(
    new ApiResponse(200, {
      insights: {
        statusCounts: globalStatusCounts,
        overallProgress: globalOverallProgress,
        barData: globalBarData,
        totalActiveDIs
      }
    }, 'DI insights fetched successfully')
  );
});

export const getDIById = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const di = await DI.findById(id).populate('purchaseOrderId');
  if (!di) {
    throw new ApiError(404, 'DI not found');
  }

  const diObj = di.toObject();
  
  // Check if linked to PR
  const hasPr = await Pr.exists({ diNo: di.diNumber });
  (diObj as any).isLocked = di.status === 'Received' || !!hasPr;

  res.status(200).json(
    new ApiResponse(200, diObj, 'DI fetched successfully')
  );
});

export const updateDIStatus = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { status } = req.body;

  const di = await DI.findByIdAndUpdate(
    id,
    { status },
    { returnDocument: 'after', runValidators: true }
  );

  if (!di) {
    throw new ApiError(404, 'DI not found');
  }

  res.status(200).json(
    new ApiResponse(200, di, 'DI status updated successfully')
  );
});

export const receiveDI = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const di = await DI.findById(id);

  if (!di) {
    throw new ApiError(404, 'DI not found');
  }

  if (di.status === 'Received') {
    throw new ApiError(400, 'DI has already been received');
  }

  di.status = 'Received';
  await di.save();

  // In a full implementation, we would increment the inventory for the specific items here.
  // We'll leave the inventory adjustment logic stubbed out since inventory is metadata driven.

  res.status(200).json(
    new ApiResponse(200, di, 'DI Received Successfully')
  );
});

export const updateDI = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const data = req.body;

  const existingDI = await DI.findById(id);
  if (!existingDI) {
    throw new ApiError(404, 'DI not found');
  }

  // Parse lineItems if they come as string from multipart/form-data
  let parsedLineItems = data.lineItems || [];
  if (typeof parsedLineItems === 'string') {
    try {
      parsedLineItems = JSON.parse(parsedLineItems);
    } catch (e) {
      parsedLineItems = [];
    }
  }

  // Preserve _id, invoicedQuantity, and MHROV tracking fields on existing lines
  if (Array.isArray(parsedLineItems)) {
    const normStr = (v?: any) => String(v || '').replace(/\s+/g, '').toLowerCase();
    const usedOldIds = new Set<string>();
    parsedLineItems = parsedLineItems.map((newLi: any) => {
      const oldLi = existingDI.lineItems.find((li: any) => {
        if (usedOldIds.has(li._id.toString())) return false;
        if (newLi._id && li._id.toString() === newLi._id.toString()) return true;
        const itemMatch = (li.itemId && newLi.itemId && li.itemId.toString() === newLi.itemId.toString()) ||
          normStr(li.itemName) === normStr(newLi.itemName);
        if (!itemMatch) return false;
        const circMatch = !li.circle || !newLi.circle || normStr(li.circle) === normStr(newLi.circle);
        const pkgMatch = !li.package || !newLi.package || normStr(li.package) === normStr(newLi.package);
        const loaMatch = !li.loaSerialNo || !newLi.loaSerialNo || normStr(li.loaSerialNo) === normStr(newLi.loaSerialNo);
        return circMatch && pkgMatch && loaMatch;
      });
      if (oldLi) usedOldIds.add(oldLi._id.toString());

      const invoicedQuantity = oldLi?.invoicedQuantity || newLi.invoicedQuantity || 0;
      const mhrovDoneQty = oldLi?.mhrovDoneQty || 0;
      const pendingMhrovQty = Math.max(0, Number(newLi.quantity || 0) - mhrovDoneQty);
      let mhrovStatus = 'PENDING';
      if (mhrovDoneQty > 0) {
        mhrovStatus = pendingMhrovQty <= 0 ? 'COMPLETED' : 'PARTIAL';
      }
      return {
        ...newLi,
        ...(oldLi?._id ? { _id: oldLi._id } : {}),
        invoicedQuantity,
        mhrovDoneQty,
        pendingMhrovQty,
        mhrovStatus
      };
    });
  }

  // Validate units against Master Item List
  const validation = await validateLineItemsUnit(parsedLineItems);
  if (!validation.isValid) {
    throw new ApiError(400, validation.message);
  }

  // Process new attachments
  const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
  if (files?.['diLetterCopyUrl']?.[0]) {
    existingDI.diLetterCopyUrl = `/uploads/dis/${files['diLetterCopyUrl'][0].filename}`;
  } else if (data.removeDiLetterCopyUrl === 'true') {
    existingDI.diLetterCopyUrl = undefined;
  }

  if (files?.['inspectionReportCopyUrl']?.[0]) {
    existingDI.inspectionReportCopyUrl = `/uploads/dis/${files['inspectionReportCopyUrl'][0].filename}`;
  } else if (data.removeInspectionReportCopyUrl === 'true') {
    existingDI.inspectionReportCopyUrl = undefined;
  }

  // Check Lifecycle State
  const lifecycle = await getDiLifecycleState(existingDI);

  // Get unique item ids from before and after update
  const oldItemIds = existingDI.lineItems.map((li: any) => li.itemId?.toString()).filter(Boolean);
  const newItemIds = parsedLineItems.map((li: any) => li.itemId?.toString()).filter(Boolean);
  const allAffectedItemIds = Array.from(new Set([...oldItemIds, ...newItemIds]));

  if (lifecycle.state === 'FULLY_INVOICED') {
    // If FULLY_INVOICED, we ONLY allow updating notes or attachments (already processed above)
    if (data.notes !== undefined) existingDI.notes = data.notes;
    // Disallow line items, status changes, etc.
  } else if (lifecycle.state === 'PARTIALLY_INVOICED') {
    // Block vendor, diNumber (which isn't updated anyway here, but let's be sure), and line items that are billed
    if (data.notes !== undefined) existingDI.notes = data.notes;
    if (data.status) existingDI.status = data.status;
    
    // Ensure vendorName and diNumber are not changed
    if (data.vendorName && data.vendorName !== existingDI.vendorName) {
      throw new ApiError(400, 'Cannot change Vendor Name because this DI is partially invoiced/received.');
    }

    // Validate line items
    // Block reducing quantity below already billed quantity
    // Block deleting invoiced line items
    for (const oldLi of existingDI.lineItems) {
      const itemIdStr = oldLi.itemId?.toString();
      const billedQty = itemIdStr ? lifecycle.itemBilledMap.get(itemIdStr) || 0 : 0;
      
      if (billedQty > 0) {
        // Find it in parsedLineItems
        const newLi = parsedLineItems.find((li: any) => li.itemId?.toString() === itemIdStr);
        if (!newLi) {
          throw new ApiError(400, `Cannot delete item '${oldLi.itemName}' because ${billedQty} units have already been invoiced or received.`);
        }
        if (Number(newLi.quantity) < billedQty) {
          throw new ApiError(400, `Cannot reduce quantity of '${oldLi.itemName}' below ${billedQty} because it has already been invoiced or received.`);
        }
      }
    }
    existingDI.lineItems = parsedLineItems;
  } else {
    // DRAFT / UNLINKED: Not locked, allow full update
    if (data.status) existingDI.status = data.status;
    if (data.notes !== undefined) existingDI.notes = data.notes;
    if (data.vendorName !== undefined) existingDI.vendorName = data.vendorName;
    if (data.poNumber !== undefined) existingDI.poNumber = data.poNumber;
    if (data.purchaseOrderId !== undefined) existingDI.purchaseOrderId = data.purchaseOrderId || undefined;
    existingDI.lineItems = parsedLineItems;
  }

  const updatedDI = await existingDI.save();

  for (const id of allAffectedItemIds) {
    SummaryService.rebuildForItem(id).catch(console.error);
  }

  res.status(200).json(
    new ApiResponse(200, updatedDI, 'DI Updated Successfully')
  );
});

export const importDIs = asyncHandler(async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No CSV file uploaded' });
    }

    const uploadMode =
      req.body.mode === 'merge'
        ? 'merge'
        : req.body.mode === 'update_amount_rate'
        ? 'update_amount_rate'
        : 'replace';

    const parser = parseAndSanitizeCsv(req.file.buffer);
    const rows: Record<string, string>[] = [];
    const tempCodes = new Set<string>();
    const loaSerialNos = new Set<string>();
    const itemNames = new Set<string>();

    for await (const r of parser) {
      const row = r as Record<string, string>;
      rows.push(row);

      const tempCode = (row['TempCode'] || row['tempCode'] || '').trim();
      const loaSerialNo = (row['LoaSerialNo'] || row['loaSerialNo'] || '').trim();
      const itemName = (row['ItemName'] || row['itemName'] || row['Item Name'] || '').trim();

      if (tempCode) tempCodes.add(tempCode);
      if (loaSerialNo) loaSerialNos.add(loaSerialNo);
      if (itemName) itemNames.add(itemName);
    }

    // 1. Bulk pre-fetch matching items
    const orConditions: any[] = [];
    if (tempCodes.size > 0) orConditions.push({ 'dynamicData.tempCode': { $in: Array.from(tempCodes) } });
    if (loaSerialNos.size > 0) {
      const serials = Array.from(loaSerialNos);
      orConditions.push({ 'dynamicData.loaSerialNo': { $in: serials } });
      orConditions.push({ 'dynamicData.loaSerialNumber': { $in: serials } });
      orConditions.push({ 'dynamicData.sku': { $in: serials } });
    }
    if (itemNames.size > 0) {
      const names = Array.from(itemNames).map(n => new RegExp(`^${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
      orConditions.push({ 'dynamicData.name': { $in: names } });
    }

    const existingItems = orConditions.length > 0 ? await Item.find({ $or: orConditions }) : [];

    const findItemInMemory = (tCode?: string, loaSrNo?: string, name?: string, pkg?: string, circ?: string) => {
      const isMatch = (a?: string, b?: string) => {
        const valA = (a || '').replace(/\s+/g, '').toLowerCase();
        const valB = (b || '').replace(/\s+/g, '').toLowerCase();
        return valA === valB;
      };

      // Circle is a primary key — always filter by it first
      let candidates = existingItems;
      if (circ) {
        candidates = candidates.filter(i => isMatch(i.dynamicData?.circle, circ));
      }

      // 1. Primary match: LOA Serial No within the circle
      if (loaSrNo) {
        const loaMatches = candidates.filter(i =>
          isMatch(i.dynamicData?.loaSerialNo || i.dynamicData?.sku || i.dynamicData?.loaSrNo, loaSrNo)
        );
        if (loaMatches.length > 0) return loaMatches[0];
      }

      // 2. Secondary match: TempCode + Name + Package within the circle
      if (tCode) candidates = candidates.filter(i => isMatch(i.dynamicData?.tempCode, tCode));
      if (name) candidates = candidates.filter(i => isMatch(i.dynamicData?.name, name));
      if (pkg) candidates = candidates.filter(i => isMatch(i.dynamicData?.package, pkg));

      return candidates.length > 0 ? candidates[0] : null;
    };

    // 2. Build disMap in-memory
    const disMap: Record<string, any> = {};
    const errors: any[] = [];

    for (const row of rows) {
      const diNumber = row['DINumber'] || row['diNumber'] || row['DI Number'];
      if (!diNumber) continue;

      const parseCsvDate = (dStr?: string): Date => {
        if (!dStr) return new Date();
        let cleaned = dStr.replace(/\.+/g, '.').trim();
        const parts = cleaned.split(/[.\-\/]/);
        if (parts.length === 3) {
          if (parts[0].length <= 2 && parts[1].length <= 2 && parts[2].length === 4) {
            const d = new Date(`${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`);
            if (!isNaN(d.getTime())) return d;
          }
        }
        const p = new Date(dStr);
        if (!isNaN(p.getTime())) return p;
        return new Date();
      };

      if (!disMap[diNumber]) {
        const rawDate = row['Date'] || row['date'];
        const rawNotes = row['Notes'] ?? row['notes'];
        disMap[diNumber] = {
          diNumber,
          _poNumber: row['PurchaseOrderNumber'] || row['purchaseOrderNumber'] || '',
          vendorName: row['VendorName'] || row['vendorName'] || row['Vendor Name'] || '',
          date: parseCsvDate(rawDate),
          _hasExplicitDate: Boolean(rawDate && String(rawDate).trim() !== ''),
          circle: row['Circle'] || row['circle'],
          package: row['Package'] || row['package'],
          status: row['Status'] || row['status'] || 'Active',
          notes: rawNotes,
          _hasExplicitNotes: rawNotes !== undefined && String(rawNotes).trim() !== '',
          lineItems: [],
        };
      }

      const itemName = row['ItemName'] || row['itemName'] || row['Item Name'];
      const quantity = Number(row['Quantity'] || row['quantity'] || 0);
      const rate = Number(row['Rate'] || row['rate'] || 0) || 0;
      const rawAmount = Number(row['Amount'] || row['amount'] || 0) || 0;
      const tempCode = row['TempCode'] || row['tempCode'];
      const loaSerialNo = row['LoaSerialNo'] || row['loaSerialNo'];
      const itemPackage = row['ItemPackage'] || row['itemPackage'] || row['Package'] || row['package'];
      const itemCircle = row['ItemCircle'] || row['itemCircle'] || row['Circle'] || row['circle'];
      let unit = row['Unit'] || row['unit'] || row['Unit Name'] || row['unitName'] || row['UOM'] || row['uom'];

      if (itemName || tempCode || loaSerialNo) {
        const item = findItemInMemory(tempCode, loaSerialNo, itemName, itemPackage, itemCircle);
        const itemId = item ? item._id : null;

        if (!itemId && itemName) {
          errors.push(`Row error in DI ${diNumber}: Item '${itemName}' (TempCode: '${tempCode}', LoaSerialNo: '${loaSerialNo}', Circle: '${itemCircle || 'none'}') was not found in the master item list.`);
          continue; // MUST continue to prevent crashing when accessing item.dynamicData below
        }

        const masterUnit = item?.dynamicData ? (
          item.dynamicData.unit || 
          item.dynamicData.Unit || 
          item.dynamicData.uom || 
          item.dynamicData.UOM || 
          item.dynamicData.unitName || 
          item.dynamicData['Unit Name'] || 
          item.dynamicData.unitOfMeasurement || 
          item.dynamicData['Unit of Measurement'] || 
          item.dynamicData.measurementUnit ||
          item.dynamicData['Measurement Unit'] ||
          ''
        ) : '';

        if (unit && masterUnit && unit.toLowerCase().replace(/\./g, '').trim() !== masterUnit.toLowerCase().replace(/\./g, '').trim()) {
          errors.push(`Row error in DI ${diNumber}: Unit Mismatch - Master Item list specifies '${masterUnit}', but you provided '${unit}' for item "${itemName}"`);
          continue;
        }

        const masterLoaSerialNo = item.dynamicData?.loaSerialNo || item.dynamicData?.sku || item.dynamicData?.loaSrNo || '';
        if (loaSerialNo && masterLoaSerialNo && loaSerialNo.toString().trim() !== masterLoaSerialNo.toString().trim()) {
          errors.push(`Row error in DI ${diNumber}: LOA Serial No Mismatch - Master Item list specifies '${masterLoaSerialNo}', but you provided '${loaSerialNo}' for item "${itemName}"`);
          continue;
        }

        // Auto-fetch unit from master item if unit is missing or empty in the CSV row
        if (!unit && masterUnit) {
          unit = masterUnit;
        }

        const finalUnit = unit || (item ? (item.dynamicData?.unit || item.unit || 'Nos') : 'Nos');
        const resolvedItemName = item ? (item.dynamicData?.name || item.name || itemName) : (itemName || 'Unknown Item');
        const resolvedTempCode = tempCode || item?.dynamicData?.tempCode || '';
        const resolvedLoaSerialNo = masterLoaSerialNo || loaSerialNo;
        const resolvedPackage = item?.dynamicData?.package || itemPackage;
        const resolvedCircle = item?.dynamicData?.circle || itemCircle;

        const existingLineIndex = disMap[diNumber].lineItems.findIndex((li: any) => 
          ((itemId && li.itemId && itemId.toString() === li.itemId.toString()) ||
           (resolvedItemName === li.itemName)) &&
          (resolvedCircle === li.circle) &&
          (resolvedPackage === li.package) &&
          (resolvedLoaSerialNo === li.loaSerialNo)
        );

        if (existingLineIndex > -1) {
          if (uploadMode === 'update_amount_rate') {
            disMap[diNumber].lineItems[existingLineIndex].rate = rate;
            disMap[diNumber].lineItems[existingLineIndex].amount = rawAmount;
          } else {
            disMap[diNumber].lineItems[existingLineIndex].quantity += quantity;
            if (rate > 0) disMap[diNumber].lineItems[existingLineIndex].rate = rate;
            if (rawAmount > 0) disMap[diNumber].lineItems[existingLineIndex].amount = rawAmount;
          }
        } else {
          disMap[diNumber].lineItems.push({
            itemId,
            itemName: resolvedItemName,
            tempCode: resolvedTempCode,
            loaSerialNo: resolvedLoaSerialNo,
            package: resolvedPackage,
            circle: resolvedCircle,
            unit: finalUnit,
            quantity,
            rate,
            amount: rawAmount > 0 ? rawAmount : (rate > 0 ? quantity * rate : 0)
          });
        }
      }
    }

    // 4. Pre-fetch existing DIs, POs, and PRs to avoid sequential DB lookups in the loop
    const diNumbers = Object.keys(disMap);
    const poNumbers = Array.from(new Set(diNumbers.map(n => disMap[n]._poNumber).filter(Boolean)));

    const [existingDIs, existingPOs] = await Promise.all([
      DI.find({ diNumber: { $in: diNumbers } }).lean(),
      poNumbers.length > 0 ? PurchaseOrder.find({ purchaseOrderNumber: { $in: poNumbers }, isDeleted: { $ne: true } }) : []
    ]);

    // Use Pr dynamically imported model since it might not be strictly typed at the top
    const { Pr } = await import('../purchases/pr.schema');
    const existingPrs = await Pr.find({ diNo: { $in: existingDIs.map(d => d.diNumber) } }, { diNo: 1 });
    const prDiNumbers = new Set(existingPrs.map((pr: any) => pr.diNo));

    let successCount = 0;
    const globalAffectedItemIds = new Set<string>();
    
    const docsToInsert: any[] = [];
    const bulkUpdateOps: any[] = [];

    for (const diNumber of diNumbers) {
      const diData = disMap[diNumber];
      try {
        const existing = existingDIs.find(d => d.diNumber === diData.diNumber);

        if (diData._poNumber) {
          const po = existingPOs.find(p => p.purchaseOrderNumber === diData._poNumber);
          if (po) {
            diData.purchaseOrderId = po._id;
            if (!diData.vendorName) {
              diData.vendorName = po.vendorName;
            }
          }
        }
        delete diData._poNumber;

        if (existing) {
          if (uploadMode === 'update_amount_rate') {
            // Update only rate and amount on matching existing line items; preserve all quantities, _ids, and tracking fields
            let updatedAnyLine = false;
            const normStr = (v?: any) => String(v || '').replace(/\s+/g, '').toLowerCase();
            const updatedLineItems = existing.lineItems.map((oldLi: any) => {
              const incomingLi = diData.lineItems.find((li: any) =>
                ((li.itemId && oldLi.itemId && li.itemId.toString() === oldLi.itemId.toString()) ||
                 (normStr(li.itemName) === normStr(oldLi.itemName))) &&
                (!li.circle || !oldLi.circle || normStr(li.circle) === normStr(oldLi.circle)) &&
                (!li.package || !oldLi.package || normStr(li.package) === normStr(oldLi.package)) &&
                (!li.loaSerialNo || !oldLi.loaSerialNo || normStr(li.loaSerialNo) === normStr(oldLi.loaSerialNo))
              );
              if (!incomingLi) return oldLi;
              updatedAnyLine = true;
              const existingQty = Number(oldLi.quantity || 0);
              const newRate = incomingLi.rate > 0
                ? incomingLi.rate
                : (incomingLi.amount > 0 && existingQty > 0 ? incomingLi.amount / existingQty : Number(oldLi.rate || 0));
              const newAmount = incomingLi.amount > 0 && incomingLi.rate <= 0
                ? incomingLi.amount
                : existingQty * newRate;
              return {
                ...oldLi,
                rate: newRate,
                amount: newAmount
              };
            });

            if (!updatedAnyLine) {
              errors.push(`DI ${diData.diNumber}: No matching line items found to update rate/amount.`);
              continue;
            }

            bulkUpdateOps.push({
              updateOne: {
                filter: { _id: existing._id },
                update: {
                  $set: {
                    lineItems: updatedLineItems,
                    ...(diData._hasExplicitDate ? { date: diData.date } : {}),
                    ...(diData._hasExplicitNotes ? { notes: diData.notes } : {})
                  }
                }
              }
            });
            successCount++;
            updatedLineItems.forEach((li: any) => {
              if (li.itemId) globalAffectedItemIds.add(li.itemId.toString());
            });
            continue;
          }

          const hasPr = prDiNumbers.has(existing.diNumber);
          const isLocked = existing.status === 'Received' || hasPr;
          if (isLocked) {
            errors.push(`DI ${diData.diNumber} already exists and is locked (Received or Invoiced). Cannot update.`);
            continue;
          }

          const oldItemIds = existing.lineItems.map((li: any) => li.itemId?.toString()).filter(Boolean);

          let finalLineItems = uploadMode === 'merge' ? [...existing.lineItems] : [...diData.lineItems];

          if (uploadMode === 'merge') {
            for (const newLi of diData.lineItems) {
              const existingMatchIndex = finalLineItems.findIndex((li: any) => 
                ((li.itemId && newLi.itemId && li.itemId.toString() === newLi.itemId.toString()) || 
                 (li.itemName === newLi.itemName)) &&
                (li.circle === newLi.circle) &&
                (li.package === newLi.package) &&
                (li.loaSerialNo === newLi.loaSerialNo)
              );
              if (existingMatchIndex > -1) {
                finalLineItems[existingMatchIndex] = { ...finalLineItems[existingMatchIndex], quantity: newLi.quantity };
              } else {
                finalLineItems.push(newLi);
              }
            }
          }

          // SAP STRICT MODE: validate line items against MHROV
          let sapValidationError = null;
          for (const oldLi of existing.lineItems) {
            const mhrovDoneQty = oldLi.mhrovDoneQty || 0;
            if (mhrovDoneQty > 0) {
              const newLi = finalLineItems.find((li: any) => 
                ((li.itemId && oldLi.itemId && li.itemId.toString() === oldLi.itemId.toString()) || 
                 (li.itemName === oldLi.itemName)) &&
                (li.circle === oldLi.circle) &&
                (li.package === oldLi.package) &&
                (li.loaSerialNo === oldLi.loaSerialNo)
              );
              
              if (!newLi) {
                sapValidationError = `Cannot delete item '${oldLi.itemName}' from DI ${existing.diNumber} via import because it has active MHROVs attached.`;
                break;
              }
              
              if (Number(newLi.quantity || 0) < mhrovDoneQty && Number(newLi.quantity || 0) < Number(oldLi.quantity || 0)) {
                sapValidationError = `Cannot reduce quantity of '${oldLi.itemName}' below ${mhrovDoneQty} in DI ${existing.diNumber} because MHROVs are already attached.`;
                break;
              }
            }
          }

          if (sapValidationError) {
            errors.push(sapValidationError);
            continue; // Skip updating this DI and report the error
          }

          // Preserve MHROV tracking fields on final line items
          diData.lineItems = finalLineItems.map((newLi: any) => {
            const oldLi = existing.lineItems.find((li: any) => 
              ((li.itemId && newLi.itemId && li.itemId.toString() === newLi.itemId.toString()) || 
               (li.itemName === newLi.itemName)) &&
              (li.circle === newLi.circle) &&
              (li.package === newLi.package) &&
              (li.loaSerialNo === newLi.loaSerialNo)
            );
            const mhrovDoneQty = oldLi?.mhrovDoneQty || 0;
            const pendingMhrovQty = Math.max(0, Number(newLi.quantity || 0) - mhrovDoneQty);
            let mhrovStatus = 'PENDING';
            if (mhrovDoneQty > 0) {
              mhrovStatus = pendingMhrovQty <= 0 ? 'COMPLETED' : 'PARTIAL';
            }
            return {
              ...newLi,
              mhrovDoneQty,
              pendingMhrovQty,
              mhrovStatus
            };
          });

          bulkUpdateOps.push({
            updateOne: {
              filter: { _id: existing._id },
              update: {
                $set: {
                  date: uploadMode === 'merge' ? existing.date : diData.date,
                  ...(diData.circle && (uploadMode === 'replace' || !existing.circle) && { circle: diData.circle }),
                  ...(diData.package && (uploadMode === 'replace' || !existing.package) && { package: diData.package }),
                  ...(diData.status && (uploadMode === 'replace' || !existing.status) && { status: diData.status }),
                  ...(diData.notes !== undefined && (uploadMode === 'replace' || !existing.notes) && { notes: diData.notes }),
                  ...(diData.vendorName && (uploadMode === 'replace' || !existing.vendorName) && { vendorName: diData.vendorName }),
                  ...(diData.purchaseOrderId && (uploadMode === 'replace' || !existing.purchaseOrderId) && { purchaseOrderId: diData.purchaseOrderId }),
                  lineItems: diData.lineItems
                }
              }
            }
          });
          successCount++;

          const allAffectedItemIds = Array.from(new Set([
            ...oldItemIds,
            ...diData.lineItems.map((li: any) => li.itemId?.toString()).filter(Boolean)
          ]));
          allAffectedItemIds.forEach(id => globalAffectedItemIds.add(id));

        } else {
          if (uploadMode === 'update_amount_rate') {
            errors.push(`DI ${diData.diNumber} not found in the system. "Update Amount / Rate Only" mode only updates existing DIs.`);
            continue;
          }
          docsToInsert.push(diData);
          successCount++;
          
          for (const line of diData.lineItems) {
            if (line.itemId) globalAffectedItemIds.add(line.itemId.toString());
          }
        }
      } catch (err: any) {
        errors.push(`Failed to import DI ${diData.diNumber}: ${err.message}`);
      }
    }

    if (errors.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Import failed due to row errors. No data was imported.',
        data: { errors },
        errors
      });
    }

    try {
      if (docsToInsert.length > 0) {
        await DI.insertMany(docsToInsert);
      }
      if (bulkUpdateOps.length > 0) {
        await DI.bulkWrite(bulkUpdateOps);
      }
    } catch (error) {
      throw error;
    }

    // Process all rebuilds at the end to prevent Node/MongoDB connection pool starvation
    // Wrapped in setTimeout to ensure the HTTP response flushes before massive aggregation queries start
    const uniqueItemIds = Array.from(globalAffectedItemIds);
    setTimeout(() => {
      (async () => {
        for (let i = 0; i < uniqueItemIds.length; i += 10) {
          const chunk = uniqueItemIds.slice(i, i + 10);
          await Promise.all(chunk.map(id => SummaryService.rebuildForItem(id).catch(console.error)));
        }
      })();
    }, 1000);

    res.status(200).json({
      success: true,
      message: 'Import processed',
      data: {
        successCount,
        errors
      }
    });
  } catch (error: any) {
    res.status(400).json({
      success: false,
      message: error.message || 'Failed to import DI Registrations',
      data: { errors: [error.message] },
      error: error.message,
    });
  }
});

export const deleteDI = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;

  const di = await DI.findById(id);
  if (!di) {
    throw new ApiError(404, 'DI not found');
  }

  const lifecycle = await getDiLifecycleState(di);
  if (lifecycle.state !== 'Draft') {
    throw new ApiError(400, `Cannot delete DI ${di.diNumber}. Linked to Purchase Invoice or Store Inward Entry.`);
  }

  // SAP STRICT MODE: Prevent deletion if any MHROV is attached
  const hasMhrovs = di.lineItems.some((li: any) => (li.mhrovDoneQty || 0) > 0);
  if (hasMhrovs) {
    throw new ApiError(400, `Cannot delete DI ${di.diNumber}. It has active MHROVs attached. Please delete or reverse the MHROVs first.`);
  }

  // Soft delete instead of hard delete
  di.status = 'Cancelled';
  await di.save();

  const itemIds = di.lineItems.map((li: any) => li.itemId?.toString()).filter(Boolean);

  for (const itemId of itemIds) {
    if (itemId) SummaryService.rebuildForItem(itemId).catch(console.error);
  }

  res.status(200).json(
    new ApiResponse(200, null, 'DI deleted successfully')
  );
});

/**
 * GET /api/v1/di/item-summary
 * Get aggregated matrix of DI line items per circle
 */
export const getDIItemSummary = asyncHandler(async (req: Request, res: Response) => {
  const { package: pkg, circle, search } = req.query;

  const matchStage: any = { status: { $ne: 'Cancelled' } };
  
  if (pkg) {
    matchStage.package = { $regex: new RegExp(pkg as string, 'i') };
  }
  
  if (circle) {
    matchStage.circle = { $regex: new RegExp(circle as string, 'i') };
  }

  // Pipeline for aggregating DI line items
  const pipeline: any[] = [
    { $match: matchStage },
    { $unwind: "$lineItems" },
  ];

  if (search) {
    const s = search.toString();
    const escapedS = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pipeline.push({
      $match: {
        $or: [
          { 'lineItems.itemName': { $regex: new RegExp(escapedS, 'i') } },
          { 'lineItems.loaSerialNo': { $regex: new RegExp(escapedS, 'i') } },
          { 'lineItems.tempCode': { $regex: new RegExp(escapedS, 'i') } },
          { 'diNumber': { $regex: new RegExp(escapedS, 'i') } }
        ]
      }
    });
  }

  pipeline.push(
    {
      $project: {
        diNumber: 1,
        package: 1,
        docCircle: "$circle", // fallback circle
        lineItems: 1,
        resolvedCircle: {
          $toLower: { $cond: [{ $ifNull: ["$lineItems.circle", false] }, "$lineItems.circle", "$circle"] }
        },
        resolvedLoa: { $cond: [{ $ifNull: ["$lineItems.loaSerialNo", false] }, "$lineItems.loaSerialNo", "$lineItems.loaSrNo"] }
      }
    },
    {
      $group: {
        _id: {
          loaSerialNo: "$resolvedLoa",
          tempCode: "$lineItems.tempCode",
          itemName: "$lineItems.itemName"
        },
        description: { $first: "$lineItems.description" },
        solanQty: {
          $sum: {
            $cond: [{ $regexMatch: { input: "$resolvedCircle", regex: /solan/i } }, "$lineItems.quantity", 0]
          }
        },
        nahanQty: {
          $sum: {
            $cond: [{ $regexMatch: { input: "$resolvedCircle", regex: /nahan/i } }, "$lineItems.quantity", 0]
          }
        },
        rampurQty: {
          $sum: {
            $cond: [{ $regexMatch: { input: "$resolvedCircle", regex: /rampur/i } }, "$lineItems.quantity", 0]
          }
        },
        rohruQty: {
          $sum: {
            $cond: [{ $regexMatch: { input: "$resolvedCircle", regex: /rohru/i } }, "$lineItems.quantity", 0]
          }
        }
      }
    },
    {
      $project: {
        _id: 0,
        loaSerialNo: "$_id.loaSerialNo",
        tempCode: "$_id.tempCode",
        itemName: "$_id.itemName",
        description: 1,
        solanQty: 1,
        nahanQty: 1,
        rampurQty: 1,
        rohruQty: 1,
        totalQty: { $add: ["$solanQty", "$nahanQty", "$rampurQty", "$rohruQty"] }
      }
    },
    {
      $sort: { totalQty: -1 } // Sort by total quantity descending
    }
  );

  const results = await DI.aggregate(pipeline);

  res.status(200).json(new ApiResponse(200, results, 'DI Item Summary fetched successfully'));
});
