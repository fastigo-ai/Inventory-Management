import { Request, Response } from "express";
import { AuthRequest } from "../../core/middlewares/auth.middleware";
import { ContractorWorkOrder } from "./contractorWorkOrder.schema";
import { asyncHandler } from "../../core/utils/asyncHandler";
import { ApiError } from "../../core/utils/ApiError";
import { ApiResponse } from "../../core/utils/ApiResponse";
import mongoose from "mongoose";
import Item from '../items/item.model';
import { Contractor } from './contractor.schema';

// Utility to generate next WO number
const generateNextWoNumber = async () => {
  const date = new Date();
  const year = date.getFullYear().toString().substr(-2);
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const prefix = `WO-${year}${month}-`;
  
  const lastWo = await ContractorWorkOrder.findOne({ workOrderNumber: new RegExp(`^${prefix}`) })
    .sort({ workOrderNumber: -1 })
    .limit(1);

  let sequence = 1;
  if (lastWo && lastWo.workOrderNumber) {
    const lastSequence = parseInt(lastWo.workOrderNumber.split('-')[2], 10);
    if (!isNaN(lastSequence)) {
      sequence = lastSequence + 1;
    }
  }

  return `${prefix}${sequence.toString().padStart(4, '0')}`;
};

export const createWorkOrder = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user as any;
  
  const workOrderNumber = await generateNextWoNumber();
  
  const payload = {
    ...req.body,
    workOrderNumber,
    createdBy: user._id,
  };

  const workOrder = await ContractorWorkOrder.create(payload);
  res.status(201).json(new ApiResponse(201, workOrder, 'Contractor Work Order created successfully'));
});

export const getWorkOrders = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { page = 1, limit = 50, package: pkg, circle, division, search, status, contractorId, activity, dateFrom, dateTo } = req.query;
  const filter: any = {};

  const contractor = contractorId || req.query.contractor;
  if (contractor && contractor !== 'All' && contractor !== 'all') {
    filter.contractorId = contractor;
  }
  if (pkg) filter.package = pkg;
  if (circle) filter.circle = circle;
  if (division) filter.division = division;
  if (status) {
    if ((status as string).includes(',')) {
      filter.status = { $in: (status as string).split(',') };
    } else {
      filter.status = status;
    }
  }

  if (activity) {
    filter.activities = activity;
  }

  if (dateFrom || dateTo) {
    filter.createdAt = {};
    if (dateFrom) {
      filter.createdAt.$gte = new Date(dateFrom as string);
    }
    if (dateTo) {
      const toDate = new Date(dateTo as string);
      toDate.setHours(23, 59, 59, 999);
      filter.createdAt.$lte = toDate;
    }
  }

  const user = req.user as any;
  const isAdmin = user?.role?.name === 'Admin' || user?.role?.name === 'Super Admin' || user?.role?.permissions?.includes('*');
  
  if (!isAdmin && user?.assignedCircle) {
    const SUB_STORE_MAP: Record<string, string[]> = {
      'Solan': ['Solan', 'Kumarhatti', 'Nalagarh'],
      'Nahan': ['Nahan'],
      'Rohru': ['Rohru'],
      'Rampur': ['Rampur'],
    };
    const allowedCircles = SUB_STORE_MAP[user.assignedCircle] || [user.assignedCircle];
    const regexCircles = allowedCircles.map(c => new RegExp(`^${c}$`, 'i'));
    
    // If frontend sent a circle, make sure it's allowed
    if (filter.circle) {
      const requestedRegex = new RegExp(`^${filter.circle}$`, 'i');
      const isAllowed = allowedCircles.some(c => c.toLowerCase() === (filter.circle as string).toLowerCase());
      if (!isAllowed) {
        return res.status(403).json(new ApiResponse(403, null, 'Forbidden: Cannot access work orders for this circle.'));
      }
      delete filter.circle;
      filter.$or = [
        { circle: requestedRegex },
        { division: requestedRegex }
      ];
    } else {
      filter.$or = [
        { circle: { $in: regexCircles } },
        { division: { $in: regexCircles } }
      ];
    }
  } else if (filter.circle) {
     const circleRegex = new RegExp(`^${filter.circle}$`, 'i');
     delete filter.circle;
     filter.$or = [
       { circle: circleRegex },
       { division: circleRegex }
     ];
  }

  if (search) {
    const searchStr = String(search);
    if (/^\d+$/.test(searchStr)) {
      filter.workOrderNumber = searchStr;
    } else {
      filter.workOrderNumber = { $regex: searchStr, $options: 'i' };
    }
  }

  const isAll = String(limit).toLowerCase() === 'all';
  const limitNum = isAll ? 0 : Math.max(1, Number(limit) || 50);
  const pageNum = isAll ? 1 : Math.max(1, Number(page) || 1);
  const skip = isAll ? 0 : (pageNum - 1) * limitNum;
  const total = await ContractorWorkOrder.countDocuments(filter);
  
  const query = ContractorWorkOrder.find(filter)
    .populate('contractorId', 'dynamicData.contractorName dynamicData.companyName dynamicData.displayName')
    .populate('createdBy', 'firstName lastName')
    .sort({ createdAt: 1 });

  if (!isAll) {
    query.skip(skip).limit(limitNum);
  }
  const workOrders = await query;

  res.status(200).json({
    success: true,
    data: {
      data: workOrders,
      pagination: {
        totalItems: total,
        currentPage: pageNum,
        limit: isAll ? total : limitNum,
        totalPages: isAll ? 1 : Math.ceil(total / limitNum)
      }
    },
    message: 'Work Orders fetched successfully'
  });
});

export const getFilters = asyncHandler(async (req: Request, res: Response) => {
  const { package: pkg, circle } = req.query;

  const packageFilter: any = {};
  if (pkg) packageFilter['package'] = String(pkg);

  const circleFilter: any = { ...packageFilter };
  if (circle) circleFilter['circle'] = String(circle);

  const packages = await ContractorWorkOrder.distinct('package');
  const circles = await ContractorWorkOrder.distinct('circle', packageFilter);
  const activities = await ContractorWorkOrder.distinct('activities', circleFilter);
  
  const contractorIds = await ContractorWorkOrder.distinct('contractorId', circleFilter);
  const contractorsFromDb = await Contractor.find({ _id: { $in: contractorIds } })
    .select('_id name dynamicData.contractorName dynamicData.companyName dynamicData.displayName')
    .lean();

  const formattedContractors = contractorsFromDb.map((c: any) => ({
    _id: c._id.toString(),
    name: c.dynamicData?.companyName || c.dynamicData?.displayName || c.dynamicData?.contractorName || c.name || 'Unknown'
  })).sort((a: any, b: any) => a.name.localeCompare(b.name));

  res.status(200).json(new ApiResponse(200, {
    packages: packages.filter(Boolean),
    circles: circles.filter(Boolean),
    activities: activities.filter(Boolean),
    contractors: formattedContractors
  }, 'Filters fetched successfully'));
});

export const getWorkOrderById = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  
  if (!mongoose.Types.ObjectId.isValid(id as string)) {
    throw new ApiError(400, 'Invalid Work Order ID');
  }

  const workOrder = await ContractorWorkOrder.findById(id)
    .populate('contractorId', 'dynamicData.contractorName dynamicData.companyName dynamicData.displayName location')
    .populate('createdBy', 'firstName lastName');
    
  if (!workOrder) {
    throw new ApiError(404, 'Work Order not found');
  }

  res.status(200).json(new ApiResponse(200, workOrder, 'Work Order fetched successfully'));
});

export const bulkImportWorkOrders = asyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req.user as any;
  const data = req.body.data;

  if (!Array.isArray(data) || data.length === 0) {
    throw new ApiError(400, 'Invalid data format or empty array');
  }

  // Group flat CSV rows by workOrderNumber
  const groupedOrders: Record<string, any[]> = {};
  data.forEach((row: any) => {
    const wo = row.workOrderNumber;
    if (!wo) return;
    if (!groupedOrders[wo]) groupedOrders[wo] = [];
    groupedOrders[wo].push(row);
  });

  const createdWorkOrders = [];
  const errors = [];

  for (const [woNumber, rows] of Object.entries(groupedOrders)) {
    try {
      // Find contractor
      const firstRow = rows[0];
      const contractorName = firstRow.contractorCompanyName || firstRow.contractorName;
      let contractor = await Contractor.findOne({
        $or: [
          { 'dynamicData.contractorName': new RegExp(`^${contractorName}$`, 'i') },
          { 'dynamicData.companyName': new RegExp(`^${contractorName}$`, 'i') },
        ]
      });

      if (!contractor) {
        throw new Error(`Contractor '${contractorName}' not found`);
      }

      // Find items
      const items = [];
      const activitiesSet = new Set<string>();
      let totalWoAmount = 0;

      for (const row of rows) {
        if (!row.itemTempCode && !row.itemActivity) continue; // Skip empty rows

        let item = null;
        if (row.itemTempCode) {
          item = await Item.findOne({ 'dynamicData.tempCode': row.itemTempCode, isDeleted: { $ne: true } });
        } else if (row.itemActivity) {
          item = await Item.findOne({ 'dynamicData.activity': row.itemActivity, isDeleted: { $ne: true } });
        }

        if (!item) {
          throw new Error(`Item not found for temp code: ${row.itemTempCode || row.itemActivity}`);
        }

        const woQty = Number(row.woQty) || 0;
        const rate = Number(row.contractorErectionRate) || 0;
        const computedAmount = woQty * rate;
        const gstType = row.gstType || 'Intra';
        const computedGstAmount = computedAmount * 0.18; // Flat 18%
        
        const amount = row.amount !== undefined && row.amount !== '' ? Number(row.amount) : computedAmount;
        const gstAmount = row.gstAmount !== undefined && row.gstAmount !== '' ? Number(row.gstAmount) : computedGstAmount;
        const totalAmount = row.totalAmount !== undefined && row.totalAmount !== '' ? Number(row.totalAmount) : (amount + gstAmount);

        const activityName = item.dynamicData?.activity || 'Manually Added (Misc)';
        activitiesSet.add(activityName);
        totalWoAmount += totalAmount;

        const circleLower = firstRow.circle?.toLowerCase();
        const computedCircleLoaQty = circleLower === 'solan' ? Number(item.dynamicData?.solanloaqty || item.dynamicData?.solanLoaQuantity || item.dynamicData?.solanLoaQty || 0) :
                     circleLower === 'nahan' ? Number(item.dynamicData?.nahanloaqty || item.dynamicData?.nahanLoaQuantity || item.dynamicData?.nahanLoaQty || 0) :
                     circleLower === 'rampur' ? Number(item.dynamicData?.rampurloaqty || item.dynamicData?.rampurLoaQuantity || item.dynamicData?.rampurLoaQty || 0) :
                     circleLower === 'rohru' ? Number(item.dynamicData?.rohruloaqty || item.dynamicData?.rohruLoaQuantity || item.dynamicData?.rohruLoaQty || 0) : 0;
                     
        const computedCircleBomQty = circleLower === 'solan' ? Number(item.dynamicData?.solanbomqty || item.dynamicData?.solanBomQuantity || item.dynamicData?.solanBomQty || 0) :
                     circleLower === 'nahan' ? Number(item.dynamicData?.nahanbomqty || item.dynamicData?.nahanBomQuantity || item.dynamicData?.nahanBomQty || 0) :
                     circleLower === 'rampur' ? Number(item.dynamicData?.rampurbomqty || item.dynamicData?.rampurBomQuantity || item.dynamicData?.rampurBomQty || 0) :
                     circleLower === 'rohru' ? Number(item.dynamicData?.rohrubomqty || item.dynamicData?.rohruBomQuantity || item.dynamicData?.rohruBomQty || 0) : 0;

        items.push({
          drawingNumber: row.drawingNumber || '',
          itemId: item._id,
          tempCode: item.dynamicData?.tempCode || '',
          activity: activityName,
          loaSrNo: item.dynamicData?.sku || item.dynamicData?.loaSrNo || '',
          description: item.dynamicData?.description || item.dynamicData?.name || '',
          unit: item.dynamicData?.unit || '',
          circleLoaQty: row.circleLoaQty !== undefined && row.circleLoaQty !== '' ? Number(row.circleLoaQty) : computedCircleLoaQty,
          circleBomQty: row.circleBomQty !== undefined && row.circleBomQty !== '' ? Number(row.circleBomQty) : computedCircleBomQty,
          alreadyIssuedQty: Number(row.alreadyIssuedQty) || 0,
          woQty,
          contractorErectionRate: rate,
          amount,
          gstType,
          gstAmount,
          totalAmount
        });
      }

      const payload = {
        workOrderNumber: woNumber,
        package: firstRow.package,
        circle: firstRow.circle,
        subcircle: firstRow.subcircle || '',
        contractorId: contractor._id,
        division: firstRow.division || '',
        subDivision: firstRow.subDivision || '',
        location: firstRow.location || '',
        remarks: firstRow.remarks || '',
        activities: Array.from(activitiesSet),
        items,
        createdBy: user._id,
        status: firstRow.status || 'Draft',
        totalWoAmount
      };

      const workOrder = await ContractorWorkOrder.create(payload);
      createdWorkOrders.push(workOrder);

    } catch (err: any) {
      errors.push({ workOrderNumber: woNumber, message: err.message });
    }
  }

  res.status(200).json({
    success: true,
    data: {
      created: createdWorkOrders.length,
      errors
    },
    message: 'Bulk import processed'
  });
});

export const updateWorkOrderStatus = asyncHandler(async (req: AuthRequest, res: Response) => {
  const id = req.params.id as string;
  const { status } = req.body;

  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, 'Invalid Work Order ID');
  }

  const validStatuses = ['Draft', 'Approved', 'Site Approved', 'Completed'];
  if (!validStatuses.includes(status)) {
    throw new ApiError(400, 'Invalid status value');
  }

  const workOrder = await ContractorWorkOrder.findByIdAndUpdate(
    id,
    { status },
    { returnDocument: 'after' }
  );

  if (!workOrder) {
    throw new ApiError(404, 'Work Order not found');
  }

  res.status(200).json(new ApiResponse(200, workOrder, 'Work Order status updated successfully'));
});

export const updateWorkOrder = asyncHandler(async (req: AuthRequest, res: Response) => {
  const id = req.params.id as string;
  
  if (!mongoose.Types.ObjectId.isValid(id as string)) {
    throw new ApiError(400, 'Invalid Work Order ID');
  }

  const workOrder = await ContractorWorkOrder.findByIdAndUpdate(
    id,
    req.body,
    { returnDocument: 'after' }
  );

  if (!workOrder) {
    throw new ApiError(404, 'Work Order not found');
  }

  res.status(200).json(new ApiResponse(200, workOrder, 'Contractor Work Order updated successfully'));
});

export const deleteWorkOrder = asyncHandler(async (req: AuthRequest, res: Response) => {
  const id = req.params.id as string;

  if (!mongoose.Types.ObjectId.isValid(id as string)) {
    throw new ApiError(400, 'Invalid Work Order ID');
  }

  const workOrder = await ContractorWorkOrder.findByIdAndDelete(id);

  if (!workOrder) {
    throw new ApiError(404, 'Work Order not found');
  }

  res.status(200).json(new ApiResponse(200, null, 'Contractor Work Order deleted successfully'));
});
import { ContractorReturn } from './contractorReturn.schema';
import { ContractorAssignment } from './contractorAssignment.schema';
import DemandNote from '../demand-notes/demandNote.schema';
import { calculateContractorLiability } from './contractor.helper';

const generateNumber = async (model: any, prefix: string) => {
  const lastDoc = await model.findOne({ [Object.keys(model.schema.paths).find(k => k.toLowerCase().includes('number')) as string]: new RegExp(`^${prefix}`) })
    .sort({ _id: -1 })
    .limit(1);
  let sequence = 1;
  // Simplistic for snippet
  return `${prefix}${Date.now()}`; // Just a fallback
};

export const handoverWorkOrder = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const { assignments, materialDisposition } = req.body;
  // assignments is expected to be an array of objects: { itemIndex: number, contractorId: string } or a map { [itemIndex: string]: string }

  if (!mongoose.Types.ObjectId.isValid(id as string)) throw new ApiError(400, 'Invalid Work Order ID');

  const oldWo = await ContractorWorkOrder.findById(id).lean();
  if (!oldWo) throw new ApiError(404, 'Work Order not found');

  if (oldWo.handoverStatus !== 'Active') {
    throw new ApiError(400, 'Work Order is not Active');
  }

  // Normalize assignments to a Map of itemIndex -> contractorId
  const assignmentMap = new Map<number, string>();
  if (Array.isArray(assignments)) {
    assignments.forEach(a => {
      if (a.contractorId && a.itemIndex !== undefined) {
        assignmentMap.set(Number(a.itemIndex), String(a.contractorId));
      }
    });
  } else if (assignments && typeof assignments === 'object') {
    Object.keys(assignments).forEach(k => {
      if (assignments[k]) {
        assignmentMap.set(Number(k), String(assignments[k]));
      }
    });
  }

  // 1. Calculate Ledger
  const ledgerMap = await calculateContractorLiability(oldWo.contractorId.toString(), id as string);

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const returnItems: any[] = [];
    
    // Grouping structure for new contractors
    const newWoItemsByContractor: Record<string, any[]> = {};
    const transferItemsByContractor: Record<string, any[]> = {};
    const contractorCache: Record<string, any> = {};

    for (let i = 0; i < oldWo.items.length; i++) {
      const item = oldWo.items[i];
      const assignedContractorId = assignmentMap.get(i);
      
      const keyPrefix = `_${item.tempCode?.toLowerCase()}_${item.activity?.toLowerCase()}_${item.loaSrNo?.toLowerCase()}`;
      
      let jmcDone = 0;
      let unerected = 0;

      for (const drawing of oldWo.drawings) {
        const key = `${drawing.drawingNumber.toLowerCase()}${keyPrefix}`;
        const liability = ledgerMap[key] || { tillIssued: 0, wipConsumed: 0, jmcDone: 0 };
        jmcDone += liability.jmcDone;
        unerected += (liability.tillIssued - liability.wipConsumed - liability.jmcDone);
      }

      const remainingWork = (item.woQty || 0) - jmcDone;
      
      // Old contractor must return any unerected material regardless of assignment
      if (unerected > 0) {
        const transferObj = {
          itemId: item.itemId,
          tempCode: item.tempCode,
          itemName: item.itemName,
          activity: item.activity,
          loaSrNo: item.loaSrNo,
          quantity: unerected,
          rate: item.contractorErectionRate, 
          amount: unerected * (item.contractorErectionRate || 0)
        };
        returnItems.push(transferObj);
        
        // If assigned to a new contractor, we will create a Demand Note for them
        if (assignedContractorId && materialDisposition === 'TRANSFER_TO_NEW_CONTRACTOR') {
          if (!transferItemsByContractor[assignedContractorId]) transferItemsByContractor[assignedContractorId] = [];
          transferItemsByContractor[assignedContractorId].push(transferObj);
        }
      }

      // If assigned to a new contractor and there is remaining work, add to their new WO
      if (assignedContractorId && remainingWork > 0) {
        if (!newWoItemsByContractor[assignedContractorId]) newWoItemsByContractor[assignedContractorId] = [];
        newWoItemsByContractor[assignedContractorId].push({
          ...item,
          woQty: remainingWork,
          demandedQty: 0,
          alreadyIssuedQty: 0
        });
        
        if (!contractorCache[assignedContractorId]) {
           const con = await Contractor.findById(assignedContractorId).lean();
           if (con) contractorCache[assignedContractorId] = con;
        }
      }
    }

    // 2. Mark old WO as Handed Over
    await ContractorWorkOrder.findByIdAndUpdate(id, { handoverStatus: 'Handed Over' }, { session });

    // 3. Create Draft Return for old contractor
    if (returnItems.length > 0) {
      await ContractorReturn.create([{
        returnNumber: `CR-${Date.now()}`,
        date: new Date(),
        contractorId: oldWo.contractorId,
        circle: oldWo.circle,
        package: oldWo.package,
        lineItems: returnItems,
        status: 'Draft',
        createdBy: req.user?._id
      }], { session });
    }

    // 4. Create Split Drafts for New Contractors
    const newContractorIds = Object.keys(newWoItemsByContractor);
    for (const cId of newContractorIds) {
      const itemsForWo = newWoItemsByContractor[cId];
      const itemsForDn = transferItemsByContractor[cId] || [];
      const contractorInfo = contractorCache[cId];

      if (itemsForWo.length > 0) {
        // Draft WO (Keeping the exact same workOrderNumber so it shares the ID, but technically amended)
        const newWo = await ContractorWorkOrder.create([{
          ...oldWo,
          _id: new mongoose.Types.ObjectId(),
          workOrderNumber: oldWo.workOrderNumber, 
          contractorId: cId,
          amendedFromId: oldWo._id,
          originalWorkOrderId: oldWo.originalWorkOrderId || oldWo._id,
          items: itemsForWo,
          handoverStatus: 'Active',
          createdAt: new Date(),
          updatedAt: new Date()
        }], { session });

        // Draft Demand Note
        if (itemsForDn.length > 0 && contractorInfo) {
          await DemandNote.create([{
            demandNoteNumber: `DN-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            createdBy: req.user?._id,
            contractorName: contractorInfo.dynamicData?.companyName || 'Unknown',
            circle: oldWo.circle,
            package: oldWo.package,
            drawingNumber: oldWo.drawings[0]?.drawingNumber || 'MIGRATED',
            workOrderId: newWo[0]._id, 
            status: 'Draft',
            items: itemsForDn.map((item: any) => ({
              itemId: item.itemId,
              itemName: item.itemName,
              tempCode: item.tempCode,
              activity: item.activity,
              loaSrNo: item.loaSrNo,
              demandQty: item.quantity,
              stockBal: 0 
            }))
          }], { session });
        }
      }
    }

    await session.commitTransaction();
    session.endSession();

    res.status(200).json(new ApiResponse(200, null, 'Work Order handover completed successfully'));
  } catch (error: any) {
    await session.abortTransaction();
    session.endSession();
    throw new ApiError(500, error.message || 'Failed to complete handover');
  }
});