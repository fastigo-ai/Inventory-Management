import { Request, Response } from 'express';
import { ItemSummary } from './summary.schema';
import { SummaryService } from './summary.service';
import { PurchaseOrder } from '../../purchases/purchaseOrder.schema';
import { PurchaseInvoice } from '../../purchases/purchaseInvoice.schema';
import { Contractor } from '../../contractors/contractor.schema';
import { ContractorAssignment } from '../../contractors/contractorAssignment.schema';
import { ContractorInvoice } from '../../contractor-billing/contractorInvoice.schema';
import { ClientBill } from '../../client-billing/clientBill.schema';
import { ContractorReturn } from '../../contractors/contractorReturn.schema';
import { JmcRegister } from '../../jmc/jmc.schema';
import { WipRegister } from '../../wip/wip.schema';
import { WipRequiredRegister } from '../../wip-required/wipRequired.schema';
import { DI } from '../../di/di.schema';
import { StoreInwardEntry } from '../../store/storeInwardEntry.schema';
import { Mhrov } from '../../store/mhrov.schema';
import { StoreTransfer } from '../../store/storeTransfer.schema';
import Item from '../../items/item.model';
import { asyncHandler } from '../../../core/utils/asyncHandler';
import { ApiResponse } from '../../../core/utils/ApiResponse';
import { expandCircle } from '../../../utils/hierarchy';
import { stringify } from 'csv-stringify/sync';

const getCirclePackage = (circ?: string, fallbackPkg?: string): string => {
  const c = (circ || '').toLowerCase();
  if (c.includes('nahan') || c.includes('solan')) {
    return 'Package 1(S/N)';
  }
  if (c.includes('rampur') || c.includes('rohru')) {
    return 'Package 2(R/R)';
  }
  return fallbackPkg || 'All Packages';
};

export const getSummaries = asyncHandler(async (req: Request, res: Response) => {
  if (req.query.refresh === 'true' || req.query.refresh === '1') {
    SummaryService.clearCache();
  }
  const result = await SummaryService.fetchItemSummaries(req.query);
  res.status(200).json(new ApiResponse(200, result, 'Summaries fetched successfully'));
});

export const clearSummaryCache = asyncHandler(async (req: Request, res: Response) => {
  SummaryService.clearCache();
  res.status(200).json(new ApiResponse(200, null, 'Summary cache cleared successfully'));
});


export const getVendorSummary = asyncHandler(async (req: Request, res: Response) => {
  const { startDate, endDate } = req.query;
  const matchQuery: any = { status: { $ne: 'Cancelled' } };
  
  if (startDate || endDate) {
    matchQuery.date = {};
    if (startDate) matchQuery.date.$gte = new Date(startDate as string);
    if (endDate) {
      const end = new Date(endDate as string);
      end.setUTCHours(23, 59, 59, 999);
      matchQuery.date.$lte = end;
    }
  }

  // Get PO aggregations
  const poSummaries = await PurchaseOrder.aggregate([
    { $match: { isDeleted: { $ne: true } } },
    { $match: matchQuery },
    { $unwind: "$lineItems" },
    {
      $group: {
        _id: "$vendorName",
        poCount: { $addToSet: "$_id" },
        totalOrderedValue: { $sum: { $multiply: ["$lineItems.quantity", "$lineItems.rate"] } },
        totalOrderedQty: { $sum: "$lineItems.quantity" }
      }
    }
  ]);

  // Get PI aggregations (for invoices)
  const piSummaries = await PurchaseInvoice.aggregate([
    { $match: matchQuery },
    { $unwind: "$lineItems" },
    {
      $group: {
        _id: "$vendorName",
        totalInvoicedValue: { $sum: { $multiply: ["$lineItems.quantity", "$lineItems.rate"] } },
        totalInvoicedQty: { $sum: "$lineItems.quantity" }
      }
    }
  ]);

  // Merge the results
  const vendorMap = new Map();
  
  poSummaries.forEach(po => {
    vendorMap.set(po._id, {
      vendorName: po._id,
      poCount: po.poCount.length,
      totalOrderedValue: po.totalOrderedValue || 0,
      totalOrderedQty: po.totalOrderedQty || 0,
      totalInvoicedValue: 0,
      totalInvoicedQty: 0,
      pendingValue: po.totalOrderedValue || 0
    });
  });

  piSummaries.forEach(pi => {
    if (vendorMap.has(pi._id)) {
      const existing = vendorMap.get(pi._id);
      existing.totalInvoicedValue = pi.totalInvoicedValue || 0;
      existing.totalInvoicedQty = pi.totalInvoicedQty || 0;
      existing.pendingValue = existing.totalOrderedValue - existing.totalInvoicedValue;
    } else {
      vendorMap.set(pi._id, {
        vendorName: pi._id,
        poCount: 0,
        totalOrderedValue: 0,
        totalOrderedQty: 0,
        totalInvoicedValue: pi.totalInvoicedValue || 0,
        totalInvoicedQty: pi.totalInvoicedQty || 0,
        pendingValue: -(pi.totalInvoicedValue || 0)
      });
    }
  });

  const summaries = Array.from(vendorMap.values()).sort((a, b) => b.totalOrderedValue - a.totalOrderedValue);

  res.status(200).json(new ApiResponse(200, summaries, 'Vendor summary fetched successfully'));
});

export const getContractorSummary = asyncHandler(async (req: Request, res: Response) => {
  const { startDate, endDate } = req.query;
  
  const minMatch: any = {};
  const billMatch: any = { status: { $nin: ['Void', 'Rejected', 'Draft'] } };
  
  if (startDate || endDate) {
    const dateQuery: any = {};
    if (startDate) dateQuery.$gte = new Date(startDate as string);
    if (endDate) {
      const end = new Date(endDate as string);
      end.setUTCHours(23, 59, 59, 999);
      dateQuery.$lte = end;
    }
    minMatch.assignmentDate = dateQuery;
    billMatch.date = dateQuery;
  }

  const minSummaries = await ContractorAssignment.aggregate([
    { $match: minMatch },
    { $unwind: "$lineItems" },
    {
      $group: {
        _id: "$contractorFarmName",
        totalIssuedQty: { $sum: "$lineItems.quantity" },
        totalIssuedValue: { $sum: { $multiply: ["$lineItems.quantity", "$lineItems.rate"] } },
        minCount: { $addToSet: "$_id" }
      }
    }
  ]);

  const billSummaries = await ContractorInvoice.aggregate([
    { $match: billMatch },
    {
      $lookup: {
        from: 'contractors',
        localField: 'contractorId',
        foreignField: '_id',
        as: 'contractor'
      }
    },
    { $unwind: { path: "$contractor", preserveNullAndEmptyArrays: true } },
    {
      $group: {
        _id: "$contractor.companyName",
        totalBilledValue: { $sum: "$grandTotal" },
        billCount: { $addToSet: "$_id" }
      }
    }
  ]);

  // Merge the two summaries in JS
  const contractorMap = new Map();
  minSummaries.forEach(m => {
    contractorMap.set(m._id || 'Unknown', {
      contractorName: m._id || 'Unknown',
      totalIssuedQty: m.totalIssuedQty,
      totalIssuedValue: m.totalIssuedValue,
      minCount: m.minCount.length,
      totalBilledValue: 0,
      billCount: 0
    });
  });

  billSummaries.forEach(b => {
    const name = b._id || 'Unknown';
    if (contractorMap.has(name)) {
      const data = contractorMap.get(name);
      data.totalBilledValue = b.totalBilledValue;
      data.billCount = b.billCount.length;
    } else {
      contractorMap.set(name, {
        contractorName: name,
        totalIssuedQty: 0,
        totalIssuedValue: 0,
        minCount: 0,
        totalBilledValue: b.totalBilledValue,
        billCount: b.billCount.length
      });
    }
  });

  const merged = Array.from(contractorMap.values()).map(c => ({
    ...c,
    balanceLiability: c.totalIssuedValue - c.totalBilledValue
  })).sort((a, b) => b.totalIssuedValue - a.totalIssuedValue);

  res.status(200).json(new ApiResponse(200, merged, 'Contractor summary fetched successfully'));
});

export const getStoreSummary = asyncHandler(async (req: Request, res: Response) => {
  const { startDate, endDate } = req.query;
  
  const matchQuery: any = { status: 'Verified' };
  if (startDate || endDate) {
    matchQuery.date = {};
    if (startDate) matchQuery.date.$gte = new Date(startDate as string);
    if (endDate) {
      const end = new Date(endDate as string);
      end.setUTCHours(23, 59, 59, 999);
      matchQuery.date.$lte = end;
    }
  }

  const summaries = await StoreInwardEntry.aggregate([
    { $match: matchQuery },
    { $unwind: "$packingList" },
    {
      $group: {
        _id: "$circle",
        totalReceivedQty: { $sum: "$packingList.quantity" },
        totalValue: { $sum: { $multiply: ["$packingList.quantity", { $ifNull: ["$rate", 0] }] } },
        inwardCount: { $addToSet: "$_id" }
      }
    },
    {
      $project: {
        _id: 0,
        storeName: { $ifNull: ["$_id", "Unassigned Store"] },
        totalReceivedQty: 1,
        totalValue: 1,
        inwardCount: { $size: "$inwardCount" }
      }
    },
    { $sort: { totalValue: -1 } }
  ]);

  res.status(200).json(new ApiResponse(200, summaries, 'Store summary fetched successfully'));
});

export const getVendorDetails = asyncHandler(async (req: Request, res: Response) => {
  const { vendorName } = req.params;
  
  const pos = await PurchaseOrder.find({ vendorName, status: { $ne: 'Cancelled' }, isDeleted: { $ne: true } }).sort({ date: 1 });
  const invoices = await PurchaseInvoice.find({ vendorName, status: { $ne: 'Cancelled' } }).sort({ receiveDate: 1 });

  res.status(200).json(new ApiResponse(200, { pos, invoices }, 'Vendor details fetched successfully'));
});

export const getContractorDetails = asyncHandler(async (req: Request, res: Response) => {
  const { contractorName } = req.params;
  
  const mins = await ContractorAssignment.find({ contractorFarmName: contractorName }).sort({ assignmentDate: 1 });
  
  // We need to match ContractorInvoice by the actual contractor name.
  // Since ContractorInvoice only has contractorId, we can either look up or if we pass the contractorId from frontend.
  // Wait, in ContractorSummary we aggregated by contractor name. Let's just lookup the contractor.
  const invoices = await ContractorInvoice.aggregate([
    {
      $lookup: {
        from: 'contractors',
        localField: 'contractorId',
        foreignField: '_id',
        as: 'contractor'
      }
    },
    { $unwind: "$contractor" },
    { $match: { "contractor.companyName": contractorName, status: { $nin: ['Void', 'Rejected', 'Draft'] } } },
    { $sort: { date: -1 } }
  ]);

  res.status(200).json(new ApiResponse(200, { mins, invoices }, 'Contractor details fetched successfully'));
});

export const getItemDetails = asyncHandler(async (req: Request, res: Response) => {
  const { itemId } = req.params;
  
  const pos = await PurchaseOrder.find({ "lineItems.itemId": itemId, status: { $ne: 'Cancelled' }, isDeleted: { $ne: true } }).sort({ date: 1 });
  const dis = await DI.find({ "lineItems.itemId": itemId, status: { $ne: 'Cancelled' } }).sort({ date: 1 });
  const invoices = await PurchaseInvoice.find({ "lineItems.itemId": itemId, status: { $ne: 'Cancelled' } }).sort({ receiveDate: 1 });
  const mins = await ContractorAssignment.find({ "lineItems.itemId": itemId }).sort({ assignmentDate: 1 });

  res.status(200).json(new ApiResponse(200, { pos, dis, invoices, mins }, 'Item details fetched successfully'));
});

import { computeStoreItemisedSummary, clearStoreItemisedCache } from './storeItemisedSummary.service';
export { computeStoreItemisedSummary, clearStoreItemisedCache };

/**
 * GET /api/v1/reports/store-itemised-summary
 */
export const getStoreItemisedSummary = asyncHandler(async (req: Request, res: Response) => {
  const { circle, store, package: pkg, search, tempCode, itemName, hideZeroBalance, viewMode, page, limit } = req.query;

  const { rows, totals } = await computeStoreItemisedSummary({
    circle: circle as string,
    store: store as string,
    package: pkg as string,
    search: search as string,
    tempCode: tempCode as string,
    itemName: itemName as string,
    hideZeroBalance: hideZeroBalance === 'true',
    viewMode: (viewMode as any) || 'item'
  });

  let paginatedRows = rows;
  const pageNum = parseInt(page as string);
  const limitNum = parseInt(limit as string);

  if (pageNum && limitNum) {
    const skip = (pageNum - 1) * limitNum;
    paginatedRows = rows.slice(skip, skip + limitNum);
  }

  res.status(200).json(new ApiResponse(200, {
    items: paginatedRows,
    totals,
    pagination: {
      totalItems: rows.length,
      currentPage: pageNum || 1,
      limit: limitNum || rows.length,
      totalPages: limitNum ? Math.ceil(rows.length / limitNum) : 1
    }
  }, 'Store itemised summary fetched successfully'));
});

/**
 * GET /api/v1/reports/store-itemised-summary/export
 */
export const exportStoreItemisedSummary = asyncHandler(async (req: Request, res: Response) => {
  const { circle, store, package: pkg, search, tempCode, itemName, hideZeroBalance, viewMode } = req.query;

  const { rows } = await computeStoreItemisedSummary({
    circle: circle as string,
    store: store as string,
    package: pkg as string,
    search: search as string,
    tempCode: tempCode as string,
    itemName: itemName as string,
    hideZeroBalance: hideZeroBalance === 'true',
    viewMode: (viewMode as any) || 'item'
  });

  const headers = [
    'Sr No',
    'Temp Code',
    'Item Name',
    'Unit',
    'DI Qty',
    'MRHOV Qty',
    'Invoice Qty',
    'Total Issued to Contractor',
    'Total Returned by Contractor',
    'Total Transfer to Other Store',
    'Total Received From Other Store',
    'Bal at Store'
  ];

  const exportData = rows.map(r => ({
    'Sr No': r.srNo,
    'Temp Code': r.tempCode,
    'Item Name': r.name,
    'Unit': r.unit,
    'DI Qty': r.diQty || 0,
    'MRHOV Qty': r.mhrovQty || 0,
    'Invoice Qty': r.invoiceQty || r.receiptQty || 0,
    'Total Issued to Contractor': r.issuedQty,
    'Total Returned by Contractor': r.returnedQty,
    'Total Transfer to Other Store': r.transferOutQty,
    'Total Received From Other Store': r.transferInQty,
    'Bal at Store': r.balAtStore
  }));

  const csv = stringify(exportData, { header: true, columns: headers });

  const fileName = `store_itemised_summary_${String(circle || store || 'all').toLowerCase()}.csv`;
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.send(csv);
});

// In-memory cache for Matrix Summary to prevent expensive queries on every pagination/filter
const matrixCache = new Map<string, { timestamp: number; data: any[] | null; promise: Promise<any[]> | null }>();
const MATRIX_CACHE_TTL = 45 * 1000; // 45 seconds

/**
 * Shared Multi-Circle Matrix Engine matching Excel LOA/BOM summary layout
 */
export async function computeItemMatrixSummary(params: {
  package?: string | string[];
  circle?: string | string[];
  targetCircle?: string | string[];
  search?: string;
}) {
  const { package: pkg, circle, targetCircle = 'ALL', search } = params;

  const pkgArray = typeof pkg === 'string' && pkg ? pkg.split(',') : (Array.isArray(pkg) ? pkg : []);
  const circArray = typeof circle === 'string' && circle ? circle.split(',') : (Array.isArray(circle) ? circle : []);
  const targCircArray = typeof targetCircle === 'string' && targetCircle ? targetCircle.split(',') : (Array.isArray(targetCircle) ? targetCircle : []);

  const cacheKey = `${pkgArray.sort().join(',')}___${circArray.sort().join(',')}___${targCircArray.sort().join(',')}___${search || ''}`;
  const cached = matrixCache.get(cacheKey);
  if (cached && (Date.now() - cached.timestamp < MATRIX_CACHE_TTL)) {
    if (cached.promise) return await cached.promise;
    if (cached.data) return cached.data;
  }

  // Set the cache entry with a promise so concurrent requests await the same promise
  let resolvePromise: (data: any[]) => void;
  let rejectPromise: (err: any) => void;
  const dataPromise = new Promise<any[]>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  
  matrixCache.set(cacheKey, { timestamp: Date.now(), data: null, promise: dataPromise });

  try {
    const data = await computeItemMatrixSummaryInner(pkgArray, circArray, targCircArray, search);
    matrixCache.set(cacheKey, { timestamp: Date.now(), data, promise: null });
    resolvePromise!(data);
    return data;
  } catch (error) {
    matrixCache.delete(cacheKey);
    rejectPromise!(error);
    throw error;
  }
}

async function computeItemMatrixSummaryInner(pkgArray: string[], circArray: string[], targCircArray: string[], search: string | undefined) {
  const itemFilter: any = { isDeleted: { $ne: true } };

  if (pkgArray.length > 0 && !pkgArray.includes('all')) {
    itemFilter['dynamicData.package'] = { $in: pkgArray.map(p => new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')) };
  }
  if (circArray.length > 0 && !circArray.includes('all')) {
    itemFilter['dynamicData.circle'] = { $in: circArray.map(c => new RegExp(`^${c}$`, 'i')) };
  }
  if (search) {
    const searchTerm = search.toString().trim();
    const isNumeric = !isNaN(Number(searchTerm)) && searchTerm !== '';

    if (isNumeric) {
      itemFilter['dynamicData.tempCode'] = searchTerm;
    } else {
      const s = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      itemFilter.$or = [
        { 'dynamicData.name': { $regex: s, $options: 'i' } },
        { 'dynamicData.tempCode': searchTerm },
        { 'dynamicData.sku': { $regex: s, $options: 'i' } },
        { 'dynamicData.loaSerialNo': { $regex: s, $options: 'i' } }
      ];
    }
  }

  const items = await Item.find(itemFilter, { dynamicData: 1, tempCode: 1, sku: 1, name: 1, unit: 1, circle: 1, package: 1 }).lean();

  // Group master items by unique Circle + LOA Sr No
  const groupedItemsMap = new Map<string, {
    loaSerialNo: string;
    tempCode: string;
    itemName: string;
    unit: string;
    package: string;
    circle: string;
    itemIds: string[];
    nahanLoaQty: number;
    nahanBomQty: number;
    solanLoaQty: number;
    solanBomQty: number;
    rampurLoaQty: number;
    rampurBomQty: number;
    rohruLoaQty: number;
    rohruBomQty: number;
    rate: number;
    validCircles: Set<string>;
  }>();

  const itemIdToKeyMap = new Map<string, string>();
  const tempCodeToKeyMap = new Map<string, string>();

  items.forEach(it => {
    const d = it.dynamicData || {};
    const loaSrNo = String(d.loaSerialNo || d.loaSrNo || d.sku || d.tempCode || it.sku || it.tempCode || '').trim() || it._id.toString();
    const tc = String(d.tempCode || it.tempCode || '').trim();
    const name = String(d.name || d.itemName || d.description || it.name || '').trim();
    const unit = String(d.unit || it.unit || '').trim();
    const pkgVal = String(d.package || it.package || '').trim();
    const circleVal = String(d.circle || it.circle || '').trim();

    // Group by Package + Circle + LOA Sr No + Temp Code
    const groupKey = `${pkgVal ? pkgVal + '___' : ''}${circleVal ? circleVal + '___' : ''}${loaSrNo}___${tc}`;

    if (!groupedItemsMap.has(groupKey)) {
      groupedItemsMap.set(groupKey, {
        loaSerialNo: loaSrNo,
        tempCode: tc,
        itemName: name,
        unit,
        package: pkgVal,
        circle: circleVal,
        itemIds: [],
        nahanLoaQty: 0,
        nahanBomQty: 0,
        solanLoaQty: 0,
        solanBomQty: 0,
        rampurLoaQty: 0,
        rampurBomQty: 0,
        rohruLoaQty: 0,
        rohruBomQty: 0,
        rate: 0,
        validCircles: new Set<string>(),
      });
    }

    const grp = groupedItemsMap.get(groupKey)!;
    grp.validCircles.add(circleVal.toLowerCase());
    grp.itemIds.push(it._id.toString());
    itemIdToKeyMap.set(it._id.toString(), groupKey);
    if (tc) tempCodeToKeyMap.set(`${pkgVal ? pkgVal + '___' : ''}${tc}`, groupKey);
    if (tc) tempCodeToKeyMap.set(`${pkgVal ? pkgVal + '___' : ''}${circleVal ? circleVal + '___' : ''}${tc}`, groupKey);

    if (!grp.itemName && name) grp.itemName = name;
    if (!grp.tempCode && tc) grp.tempCode = tc;
    if (!grp.unit && unit) grp.unit = unit;

    const circleLower = circleVal.toLowerCase();
    const loaQty = Number(d.loaQuantity || d.quantity || 0);
    const bomQty = Number(d.bomQuantity || d.bomQty || 0);
    const itemRate = Number(d.supplyRateWithGst || d.costPrice || 150);
    
    if (itemRate > grp.rate) grp.rate = itemRate; // Keep the highest rate for the group

    // Each item strictly belongs to ONE circle
    if (circleLower.includes('solan')) {
      grp.solanLoaQty += loaQty || Number(d.solanLoaQuantity || 0);
      grp.solanBomQty += bomQty || Number(d.solanBomQuantity || 0);
    } else if (circleLower.includes('nahan')) {
      grp.nahanLoaQty += loaQty || Number(d.nahanLoaQuantity || 0);
      grp.nahanBomQty += bomQty || Number(d.nahanBomQuantity || 0);
    } else if (circleLower.includes('rampur')) {
      grp.rampurLoaQty += loaQty || Number(d.rampurLoaQuantity || 0);
      grp.rampurBomQty += bomQty || Number(d.rampurBomQuantity || 0);
    } else if (circleLower.includes('rohru')) {
      grp.rohruLoaQty += loaQty || Number(d.rohruLoaQuantity || 0);
      grp.rohruBomQty += bomQty || Number(d.rohruBomQuantity || 0);
    }
  });

  const loaCircMap = new Map<string, string[]>();
  const loaMap = new Map<string, string[]>();
  const tcCircMap = new Map<string, string[]>();

  for (const [k, grp] of groupedItemsMap.entries()) {
    const loaSr = grp.loaSerialNo;
    const tcStr = grp.tempCode;

    if (loaSr) {
      if (!loaMap.has(loaSr)) loaMap.set(loaSr, []);
      loaMap.get(loaSr)!.push(k);

      for (const validCirc of grp.validCircles) {
        const key = `${loaSr}___${validCirc}`;
        if (!loaCircMap.has(key)) loaCircMap.set(key, []);
        loaCircMap.get(key)!.push(k);
      }
    }

    if (tcStr) {
      for (const validCirc of grp.validCircles) {
        const key = `${tcStr}___${validCirc}`;
        if (!tcCircMap.has(key)) tcCircMap.set(key, []);
        tcCircMap.get(key)!.push(k);
      }
    }
  }

  const getTargetTempCodes = (lineItemId: any, lineTempCode: any, lineLoaSrNo?: any, linePkg?: any, lineCircle?: any): string[] => {
    const idStr = lineItemId ? lineItemId.toString() : '';
    const circ = String(lineCircle || '').trim().toLowerCase();

    if (idStr && itemIdToKeyMap.has(idStr)) {
      const mappedKey = itemIdToKeyMap.get(idStr)!;
      const grp = groupedItemsMap.get(mappedKey);
      
      // Validation: If the circle is specified in the transaction
      // but the master item we got by ID does not have this circle valid, ignore.
      if (grp && circ && !grp.validCircles.has(circ)) {
         // Cross-circle mismatch, ignore this itemId
      } else {
         return [mappedKey];
      }
    }
    const loaSr = String(lineLoaSrNo || '').trim();

    if (loaSr && circ) {
      const key = `${loaSr}___${circ}`;
      if (loaCircMap.has(key)) return loaCircMap.get(key)!;
    }
    if (loaSr) {
      if (loaMap.has(loaSr)) {
        if (!circ) return loaMap.get(loaSr)!;
        const matches = loaMap.get(loaSr)!.filter(k => groupedItemsMap.get(k)!.validCircles.has(circ));
        if (matches.length > 0) return matches;
      }
    }
    let tc = String(lineTempCode || '').trim();
    if (!tc && idStr && itemIdToKeyMap.has(idStr)) {
      tc = groupedItemsMap.get(itemIdToKeyMap.get(idStr)!)?.tempCode || '';
    }

    if (tc && circ) {
      const key = `${tc}___${circ}`;
      if (tcCircMap.has(key)) return tcCircMap.get(key)!;
    }
    
    if (idStr && itemIdToKeyMap.has(idStr)) {
      const k = itemIdToKeyMap.get(idStr)!;
      const grp = groupedItemsMap.get(k);
      if (grp && (!circ || grp.validCircles.has(circ))) return [k];
    }
    return [];
  };

  // 1-5. Run all 7 transaction queries concurrently in parallel with tight field projection
  const [dis, inwards, mhrovs, mins, jmcs, contractorInvoices, pis, wips, wipReqs] = await Promise.all([
    DI.find(
      { status: { $ne: 'Cancelled' } },
      { circle: 1, 'lineItems.quantity': 1, 'lineItems.itemId': 1, 'lineItems.tempCode': 1, 'lineItems.loaSerialNo': 1, 'lineItems.loaSrNo': 1, 'lineItems.circle': 1 }
    ).lean(),
    StoreInwardEntry.find(
      { status: { $ne: 'Voided' } },
      { circle: 1, subcircle: 1, billingFrom: 1, invoiceQty: 1, acceptedQty: 1, totalQty: 1, itemId: 1, tempCode: 1, loaSerialNo: 1, loaSrNo: 1, serialNumber: 1, package: 1 }
    ).lean(),
    Mhrov.find(
      { status: { $ne: 'Cancelled' } },
      { circle: 1, 'items.mhrovDoneQty': 1, 'items.itemId': 1 }
    ).lean(),
    ContractorAssignment.find(
      {},
      { circle: 1, 'lineItems.quantity': 1, 'lineItems.itemId': 1, 'lineItems.tempCode': 1, 'lineItems.loaSerialNo': 1, 'lineItems.loaSrNo': 1, 'lineItems.circle': 1 }
    ).lean(),
    JmcRegister.find(
      { status: { $nin: ['Rejected', 'Cancelled'] } },
      { circle: 1, 'items.approvedQty': 1, 'items.claimedQty': 1, 'items.itemId': 1, 'items.tempCode': 1, 'items.loaSerialNo': 1, 'items.loaSrNo': 1, 'items.circle': 1 }
    ).lean(),
    ContractorInvoice.find(
      { status: { $nin: ['Rejected', 'Cancelled'] as any[] } },
      { 'legacyMetadata.circle': 1, circle: 1, 'legacyMetadata.package': 1, package: 1, billingCategory: 1, stage: 1, 'lineItems.erectedQty': 1, 'lineItems.jmcDoneQty': 1, 'lineItems.quantity': 1, 'lineItems.itemId': 1, 'lineItems.tempCode': 1, 'lineItems.loaSrNo': 1, 'lineItems.loaSerialNo': 1, 'lineItems.legacyData': 1, 'lineItems.baseAmount': 1, 'lineItems.totalAmount': 1, 'lineItems.rate': 1 }
    ).lean(),
    ClientBill.find(
      { billType: 'Supply', status: { $nin: ['Rejected', 'Cancelled'] as any[] } },
      { circle: 1, package: 1, stage: 1, 'items.raBillQty': 1, 'items.itemId': 1, 'items.tempCode': 1, 'items.loaSrNo': 1, 'items.totalAmount': 1, 'items.gstAmount': 1, 'items.boqRate': 1 }
    ).lean(),
    WipRegister.find(
      { status: { $nin: ['Rejected', 'Cancelled'] } },
      { circle: 1, 'items.approvedQty': 1, 'items.claimedQty': 1, 'items.itemId': 1, 'items.tempCode': 1, 'items.loaSerialNo': 1, 'items.loaSrNo': 1, 'items.circle': 1 }
    ).lean(),
    WipRequiredRegister.find(
      { status: { $nin: ['Rejected', 'Cancelled'] } },
      { circle: 1, 'items.approvedQty': 1, 'items.claimedQty': 1, 'items.itemId': 1, 'items.tempCode': 1, 'items.loaSerialNo': 1, 'items.loaSrNo': 1, 'items.circle': 1 }
    ).lean()
  ]);

  // 1. Dispatched (DI)
  const diMap = new Map<string, Record<string, number>>();
  dis.forEach(d => {
    const docCircle = (d.circle || '').toLowerCase();
    (d.lineItems || []).forEach((line: any) => {
      const qty = Number(line.quantity || 0);
      if (qty > 0) {
        const lineCirc = (line.circle || docCircle || '').toLowerCase();
        const targetTCs = getTargetTempCodes(line.itemId, line.tempCode, line.loaSerialNo || line.loaSrNo || line.sku, line.package || d.package, lineCirc);
        if (targetTCs.length === 1) {
           const tc = targetTCs[0];
           if (!diMap.has(tc)) diMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
           const obj = diMap.get(tc)!;
           if (lineCirc.includes('solan')) obj.solan += qty;
           else if (lineCirc.includes('nahan')) obj.nahan += qty;
           else if (lineCirc.includes('rampur')) obj.rampur += qty;
           else if (lineCirc.includes('rohru')) obj.rohru += qty;
           else obj.nahan += qty;
        } else if (targetTCs.length > 1) {
           let totalLoaQty = 0;
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 if (lineCirc.includes('solan')) totalLoaQty += grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) totalLoaQty += grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
              }
           });
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 let myLoaQty = 0;
                 if (lineCirc.includes('solan')) myLoaQty = grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) myLoaQty = grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) myLoaQty = grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) myLoaQty = grp.rohruLoaQty;
                 
                 const distributedQty = totalLoaQty > 0 ? (qty * (myLoaQty / totalLoaQty)) : (qty / targetTCs.length);
                 if (!diMap.has(tc)) diMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
                 const obj = diMap.get(tc)!;
                 if (lineCirc.includes('solan')) obj.solan += distributedQty;
                 else if (lineCirc.includes('nahan')) obj.nahan += distributedQty;
                 else if (lineCirc.includes('rampur')) obj.rampur += distributedQty;
                 else if (lineCirc.includes('rohru')) obj.rohru += distributedQty;
                 else obj.nahan += distributedQty;
              }
           });
        }
      }
    });
  });

  // 2. Inward (Store Receipts / MRHOV / SRV)
  const inwardMap = new Map<string, Record<string, number>>();
  const invQtyMap = new Map<string, Record<string, number>>();
  inwards.forEach(doc => {
    const qty = Number(doc.invoiceQty || doc.acceptedQty || doc.totalQty || 0);
    const invoiceQtyRaw = Number(doc.invoiceQty || 0);
    if (qty > 0) {
      const circ = (doc.circle || doc.subcircle || doc.billingFrom || '').toLowerCase();
      const targetTCs = getTargetTempCodes(doc.itemId, doc.tempCode, doc.serialNumber || doc.loaSerialNo || (doc as any).loaSrNo || (doc as any).sku, (doc as any).package, circ);
      
      if (targetTCs.length === 1) {
         const tc = targetTCs[0];
         if (!inwardMap.has(tc)) inwardMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
         if (!invQtyMap.has(tc)) invQtyMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
         const m = inwardMap.get(tc)!;
         const im = invQtyMap.get(tc)!;
         if (circ.includes('solan')) { m.solan += qty; im.solan += invoiceQtyRaw; }
         else if (circ.includes('nahan')) { m.nahan += qty; im.nahan += invoiceQtyRaw; }
         else if (circ.includes('rampur')) { m.rampur += qty; im.rampur += invoiceQtyRaw; }
         else if (circ.includes('rohru')) { m.rohru += qty; im.rohru += invoiceQtyRaw; }
         else { m.nahan += qty; im.nahan += invoiceQtyRaw; }
      } else if (targetTCs.length > 1) {
         let totalLoaQty = 0;
         targetTCs.forEach(tc => {
            const grp = groupedItemsMap.get(tc);
            if (grp) {
               if (circ.includes('solan')) totalLoaQty += grp.solanLoaQty;
               else if (circ.includes('nahan')) totalLoaQty += grp.nahanLoaQty;
               else if (circ.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
               else if (circ.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
            }
         });
         targetTCs.forEach(tc => {
            const grp = groupedItemsMap.get(tc);
            if (grp) {
               let myLoaQty = 0;
               if (circ.includes('solan')) myLoaQty = grp.solanLoaQty;
               else if (circ.includes('nahan')) myLoaQty = grp.nahanLoaQty;
               else if (circ.includes('rampur')) myLoaQty = grp.rampurLoaQty;
               else if (circ.includes('rohru')) myLoaQty = grp.rohruLoaQty;
               
               const distributedQty = totalLoaQty > 0 ? (qty * (myLoaQty / totalLoaQty)) : (qty / targetTCs.length);
               const distributedInvQty = totalLoaQty > 0 ? (invoiceQtyRaw * (myLoaQty / totalLoaQty)) : (invoiceQtyRaw / targetTCs.length);
               if (!inwardMap.has(tc)) inwardMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
               if (!invQtyMap.has(tc)) invQtyMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
               const m = inwardMap.get(tc)!;
               const im = invQtyMap.get(tc)!;
               if (circ.includes('solan')) { m.solan += distributedQty; im.solan += distributedInvQty; }
               else if (circ.includes('nahan')) { m.nahan += distributedQty; im.nahan += distributedInvQty; }
               else if (circ.includes('rampur')) { m.rampur += distributedQty; im.rampur += distributedInvQty; }
               else if (circ.includes('rohru')) { m.rohru += distributedQty; im.rohru += distributedInvQty; }
               else { m.nahan += distributedQty; im.nahan += distributedInvQty; }
            }
         });
      }
    }
  });

  // 2b. MHROV
  const mhrovMap = new Map<string, Record<string, number>>();
  mhrovs.forEach(doc => {
    const docCirc = (doc.circle || '').toLowerCase();
    (doc.items || []).forEach((line: any) => {
      const qty = Number(line.mhrovDoneQty || 0);
      if (qty > 0) {
        const targetTCs = getTargetTempCodes(line.itemId, undefined, undefined, undefined, docCirc);
        if (targetTCs.length === 1) {
          const tc = targetTCs[0];
          if (!mhrovMap.has(tc)) mhrovMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
          const m = mhrovMap.get(tc)!;
          if (docCirc.includes('solan')) m.solan += qty;
          else if (docCirc.includes('nahan')) m.nahan += qty;
          else if (docCirc.includes('rampur')) m.rampur += qty;
          else if (docCirc.includes('rohru')) m.rohru += qty;
          else m.nahan += qty;
        } else if (targetTCs.length > 1) {
          let totalLoaQty = 0;
          targetTCs.forEach(tc => {
            const grp = groupedItemsMap.get(tc);
            if (grp) {
               if (docCirc.includes('solan')) totalLoaQty += grp.solanLoaQty;
               else if (docCirc.includes('nahan')) totalLoaQty += grp.nahanLoaQty;
               else if (docCirc.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
               else if (docCirc.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
            }
          });
          targetTCs.forEach(tc => {
            const grp = groupedItemsMap.get(tc);
            if (grp) {
               let myLoaQty = 0;
               if (docCirc.includes('solan')) myLoaQty = grp.solanLoaQty;
               else if (docCirc.includes('nahan')) myLoaQty = grp.nahanLoaQty;
               else if (docCirc.includes('rampur')) myLoaQty = grp.rampurLoaQty;
               else if (docCirc.includes('rohru')) myLoaQty = grp.rohruLoaQty;
               
               const distributedQty = totalLoaQty > 0 ? (qty * (myLoaQty / totalLoaQty)) : (qty / targetTCs.length);
               if (!mhrovMap.has(tc)) mhrovMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
               const m = mhrovMap.get(tc)!;
               if (docCirc.includes('solan')) m.solan += distributedQty;
               else if (docCirc.includes('nahan')) m.nahan += distributedQty;
               else if (docCirc.includes('rampur')) m.rampur += distributedQty;
               else if (docCirc.includes('rohru')) m.rohru += distributedQty;
               else m.nahan += distributedQty;
            }
          });
        }
      }
    });
  });

  // 3. MIN / Issue (Contractor Assignment)
  const minMap = new Map<string, Record<string, number>>();
  mins.forEach(doc => {
    const docCirc = (doc.circle || '').toLowerCase();
    (doc.lineItems || []).forEach((line: any) => {
      const qty = Number(line.quantity || 0);
      if (qty > 0) {
        const lineCirc = (line.circle || docCirc || '').toLowerCase();
        const targetTCs = getTargetTempCodes(line.itemId, line.tempCode, line.loaSerialNo || line.loaSrNo || line.sku, line.package || (doc as any).package, lineCirc);
        
        if (targetTCs.length === 1) {
           const tc = targetTCs[0];
           if (!minMap.has(tc)) minMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
           const m = minMap.get(tc)!;
           if (lineCirc.includes('solan')) m.solan += qty;
           else if (lineCirc.includes('nahan')) m.nahan += qty;
           else if (lineCirc.includes('rampur')) m.rampur += qty;
           else if (lineCirc.includes('rohru')) m.rohru += qty;
           else m.nahan += qty;
        } else if (targetTCs.length > 1) {
           let totalLoaQty = 0;
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 if (lineCirc.includes('solan')) totalLoaQty += grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) totalLoaQty += grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
              }
           });
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 let myLoaQty = 0;
                 if (lineCirc.includes('solan')) myLoaQty = grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) myLoaQty = grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) myLoaQty = grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) myLoaQty = grp.rohruLoaQty;
                 
                 const distributedQty = totalLoaQty > 0 ? (qty * (myLoaQty / totalLoaQty)) : (qty / targetTCs.length);
                 if (!minMap.has(tc)) minMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
                 const m = minMap.get(tc)!;
                 if (lineCirc.includes('solan')) m.solan += distributedQty;
                 else if (lineCirc.includes('nahan')) m.nahan += distributedQty;
                 else if (lineCirc.includes('rampur')) m.rampur += distributedQty;
                 else if (lineCirc.includes('rohru')) m.rohru += distributedQty;
                 else m.nahan += distributedQty;
              }
           });
        }
      }
    });
  });

  // 4a. JMC Work (formerly IMC Work)
  const imcMap = new Map<string, Record<string, number>>();
  jmcs.forEach(doc => {
    const docCirc = ((doc as any).circle || '').toLowerCase();
    ((doc as any).items || []).forEach((line: any) => {
      const qty = Number(line.approvedQty || line.claimedQty || 0);
      if (qty > 0) {
        const lineCirc = (line.circle || docCirc || '').toLowerCase();
        const targetTCs = getTargetTempCodes(line.itemId, line.tempCode, line.loaSerialNo || line.loaSrNo || line.sku, line.package || (doc as any).package, lineCirc);
        if (targetTCs.length === 1) {
           const tc = targetTCs[0];
           if (!imcMap.has(tc)) imcMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
           const imcObj = imcMap.get(tc)!;
           if (lineCirc.includes('solan')) imcObj.solan += qty;
           else if (lineCirc.includes('nahan')) imcObj.nahan += qty;
           else if (lineCirc.includes('rampur')) imcObj.rampur += qty;
           else if (lineCirc.includes('rohru')) imcObj.rohru += qty;
           else imcObj.nahan += qty;
        } else if (targetTCs.length > 1) {
           let totalLoaQty = 0;
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 if (lineCirc.includes('solan')) totalLoaQty += grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) totalLoaQty += grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
              }
           });
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 let myLoaQty = 0;
                 if (lineCirc.includes('solan')) myLoaQty = grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) myLoaQty = grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) myLoaQty = grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) myLoaQty = grp.rohruLoaQty;
                 
                 const distributedQty = totalLoaQty > 0 ? (qty * (myLoaQty / totalLoaQty)) : (qty / targetTCs.length);
                 if (!imcMap.has(tc)) imcMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
                 const imcObj = imcMap.get(tc)!;
                 if (lineCirc.includes('solan')) imcObj.solan += distributedQty;
                 else if (lineCirc.includes('nahan')) imcObj.nahan += distributedQty;
                 else if (lineCirc.includes('rampur')) imcObj.rampur += distributedQty;
                 else if (lineCirc.includes('rohru')) imcObj.rohru += distributedQty;
                 else imcObj.nahan += distributedQty;
              }
           });
        }
      }
    });
  });

  // 4b. Erection Billed & Contractor Billed (Contractor Invoices)
  const getErecInit = () => ({
    solan: 0, solan_90: 0, solan_10: 0, solan_amt: 0, solan_90_amt: 0, solan_10_amt: 0,
    nahan: 0, nahan_90: 0, nahan_10: 0, nahan_amt: 0, nahan_90_amt: 0, nahan_10_amt: 0,
    rampur: 0, rampur_90: 0, rampur_10: 0, rampur_amt: 0, rampur_90_amt: 0, rampur_10_amt: 0,
    rohru: 0, rohru_90: 0, rohru_10: 0, rohru_amt: 0, rohru_90_amt: 0, rohru_10_amt: 0,
    total_qty: 0, total_90: 0, total_10: 0, total_amt: 0, total_90_amt: 0, total_10_amt: 0
  });
  const getContInit = () => ({
    solan: 0, solan_amt: 0, nahan: 0, nahan_amt: 0, rampur: 0, rampur_amt: 0, rohru: 0, rohru_amt: 0,
    total_qty: 0, total_amt: 0
  });

  const erectionMap = new Map<string, any>();
  const contractorBillMap = new Map<string, any>();

  contractorInvoices.forEach(doc => {
    const docCirc = ((doc as any).legacyMetadata?.circle || (doc as any).circle || '').toLowerCase();
    const docPkg = (doc as any).legacyMetadata?.package || (doc as any).package;
    const stageStr = ((doc as any).stage || '').toLowerCase();
    const isErection = ((doc as any).billingCategory || '').toLowerCase().includes('erection');
    
    const lines = (doc as any).lineItems || (doc as any).items || [];
    lines.forEach((line: any) => {
      const qty = Number(line.erectedQty || line.jmcDoneQty || line.quantity || line.raBillQty || 0);
      const lineAmt = Number(line.totalAmount || line.baseAmount || 0) || (qty * Number(line.rate || 0));
      if (qty > 0 || lineAmt > 0) {
        const lineCirc = (line.circle || docCirc || '').toLowerCase();
        const loaNo = line.loaSrNo || line.loaSerialNo || line.legacyData?.loaSerialNo || line.sku;
        const targetTCs = getTargetTempCodes(line.itemId, line.tempCode, loaNo, line.package || docPkg, lineCirc);

        if (isErection) {
          const applyErec = (obj: any, c: string, q: number, amt: number) => {
            obj[c] = (obj[c] || 0) + q;
            obj[`${c}_amt`] = (obj[`${c}_amt`] || 0) + amt;
            obj.total_qty = (obj.total_qty || 0) + q;
            obj.total_amt = (obj.total_amt || 0) + amt;
            if (stageStr.includes('10')) {
              obj[`${c}_10`] = (obj[`${c}_10`] || 0) + q;
              obj[`${c}_10_amt`] = (obj[`${c}_10_amt`] || 0) + amt;
              obj.total_10 = (obj.total_10 || 0) + q;
              obj.total_10_amt = (obj.total_10_amt || 0) + amt;
            } else {
              obj[`${c}_90`] = (obj[`${c}_90`] || 0) + q;
              obj[`${c}_90_amt`] = (obj[`${c}_90_amt`] || 0) + amt;
              obj.total_90 = (obj.total_90 || 0) + q;
              obj.total_90_amt = (obj.total_90_amt || 0) + amt;
            }
          };

          if (targetTCs.length === 1) {
            const tc = targetTCs[0];
            if (!erectionMap.has(tc)) erectionMap.set(tc, getErecInit());
            const erecObj = erectionMap.get(tc)!;
            const cKey = lineCirc.includes('solan') ? 'solan' : (lineCirc.includes('rampur') ? 'rampur' : (lineCirc.includes('rohru') ? 'rohru' : 'nahan'));
            applyErec(erecObj, cKey, qty, lineAmt);
          } else if (targetTCs.length > 1) {
            let totalLoaQty = 0;
            targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                if (lineCirc.includes('solan')) totalLoaQty += grp.solanLoaQty;
                else if (lineCirc.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
                else if (lineCirc.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
                else totalLoaQty += grp.nahanLoaQty;
              }
            });
            targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                const myLoa = lineCirc.includes('solan') ? grp.solanLoaQty : (lineCirc.includes('rampur') ? grp.rampurLoaQty : (lineCirc.includes('rohru') ? grp.rohruLoaQty : grp.nahanLoaQty));
                const distQ = totalLoaQty > 0 ? (qty * (myLoa / totalLoaQty)) : (qty / targetTCs.length);
                const distAmt = totalLoaQty > 0 ? (lineAmt * (myLoa / totalLoaQty)) : (lineAmt / targetTCs.length);
                if (!erectionMap.has(tc)) erectionMap.set(tc, getErecInit());
                const erecObj = erectionMap.get(tc)!;
                const cKey = lineCirc.includes('solan') ? 'solan' : (lineCirc.includes('rampur') ? 'rampur' : (lineCirc.includes('rohru') ? 'rohru' : 'nahan'));
                applyErec(erecObj, cKey, distQ, distAmt);
              }
            });
          }
        } else {
          // Contractor Service Bill
          const applyCont = (obj: any, c: string, q: number, amt: number) => {
            obj[c] = (obj[c] || 0) + q;
            obj[`${c}_amt`] = (obj[`${c}_amt`] || 0) + amt;
            obj.total_qty = (obj.total_qty || 0) + q;
            obj.total_amt = (obj.total_amt || 0) + amt;
          };
          if (targetTCs.length === 1) {
            const tc = targetTCs[0];
            if (!contractorBillMap.has(tc)) contractorBillMap.set(tc, getContInit());
            const contObj = contractorBillMap.get(tc)!;
            const cKey = lineCirc.includes('solan') ? 'solan' : (lineCirc.includes('rampur') ? 'rampur' : (lineCirc.includes('rohru') ? 'rohru' : 'nahan'));
            applyCont(contObj, cKey, qty, lineAmt);
          } else if (targetTCs.length > 1) {
            let totalLoaQty = 0;
            targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                if (lineCirc.includes('solan')) totalLoaQty += grp.solanLoaQty;
                else if (lineCirc.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
                else if (lineCirc.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
                else totalLoaQty += grp.nahanLoaQty;
              }
            });
            targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                const myLoa = lineCirc.includes('solan') ? grp.solanLoaQty : (lineCirc.includes('rampur') ? grp.rampurLoaQty : (lineCirc.includes('rohru') ? grp.rohruLoaQty : grp.nahanLoaQty));
                const distQ = totalLoaQty > 0 ? (qty * (myLoa / totalLoaQty)) : (qty / targetTCs.length);
                const distAmt = totalLoaQty > 0 ? (lineAmt * (myLoa / totalLoaQty)) : (lineAmt / targetTCs.length);
                if (!contractorBillMap.has(tc)) contractorBillMap.set(tc, getContInit());
                const contObj = contractorBillMap.get(tc)!;
                const cKey = lineCirc.includes('solan') ? 'solan' : (lineCirc.includes('rampur') ? 'rampur' : (lineCirc.includes('rohru') ? 'rohru' : 'nahan'));
                applyCont(contObj, cKey, distQ, distAmt);
              }
            });
          }
        }
      }
    });
  });

  // 5. Supply Billed (Client Bill - Supply)
  const getSupInit = () => ({ 
    solan: 0, solan_60: 0, solan_30: 0, solan_10: 0, solan_amt: 0, solan_60_amt: 0, solan_30_amt: 0, solan_10_amt: 0,
    nahan: 0, nahan_60: 0, nahan_30: 0, nahan_10: 0, nahan_amt: 0, nahan_60_amt: 0, nahan_30_amt: 0, nahan_10_amt: 0,
    rampur: 0, rampur_60: 0, rampur_30: 0, rampur_10: 0, rampur_amt: 0, rampur_60_amt: 0, rampur_30_amt: 0, rampur_10_amt: 0,
    rohru: 0, rohru_60: 0, rohru_30: 0, rohru_10: 0, rohru_amt: 0, rohru_60_amt: 0, rohru_30_amt: 0, rohru_10_amt: 0,
    total_qty: 0, total_60: 0, total_30: 0, total_10: 0, total_amt: 0, total_60_amt: 0, total_30_amt: 0, total_10_amt: 0
  });
  const supplyBilledMap = new Map<string, any>();
  pis.forEach(doc => {
    const docCirc = ((doc as any).circle || '').toLowerCase();
    const stageStr = ((doc as any).stage || '').toLowerCase();
    
    ((doc as any).items || []).forEach((line: any) => {
      const qty = Number(line.raBillQty || 0);
      const lineAmt = Number(line.totalAmount || 0) + Number(line.gstAmount || 0) || (qty * Number(line.boqRate || 0));
      if (qty > 0 || lineAmt > 0) {
        const lineCirc = (line.circle || docCirc || '').toLowerCase();
        const targetTCs = getTargetTempCodes(line.itemId, line.tempCode, line.loaSerialNo || line.loaSrNo || line.sku, line.package || (doc as any).package, lineCirc);
        
        const applyQty = (supObj: any, c: string, q: number, amt: number) => {
           supObj[c] = (supObj[c] || 0) + q;
           supObj[`${c}_amt`] = (supObj[`${c}_amt`] || 0) + amt;
           supObj.total_qty = (supObj.total_qty || 0) + q;
           supObj.total_amt = (supObj.total_amt || 0) + amt;
           if (stageStr.includes('60')) {
             supObj[`${c}_60`] = (supObj[`${c}_60`] || 0) + q;
             supObj[`${c}_60_amt`] = (supObj[`${c}_60_amt`] || 0) + amt;
             supObj.total_60 = (supObj.total_60 || 0) + q;
             supObj.total_60_amt = (supObj.total_60_amt || 0) + amt;
           } else if (stageStr.includes('30')) {
             supObj[`${c}_30`] = (supObj[`${c}_30`] || 0) + q;
             supObj[`${c}_30_amt`] = (supObj[`${c}_30_amt`] || 0) + amt;
             supObj.total_30 = (supObj.total_30 || 0) + q;
             supObj.total_30_amt = (supObj.total_30_amt || 0) + amt;
           } else if (stageStr.includes('10')) {
             supObj[`${c}_10`] = (supObj[`${c}_10`] || 0) + q;
             supObj[`${c}_10_amt`] = (supObj[`${c}_10_amt`] || 0) + amt;
             supObj.total_10 = (supObj.total_10 || 0) + q;
             supObj.total_10_amt = (supObj.total_10_amt || 0) + amt;
           } else {
             supObj[`${c}_60`] = (supObj[`${c}_60`] || 0) + q;
             supObj[`${c}_60_amt`] = (supObj[`${c}_60_amt`] || 0) + amt;
             supObj.total_60 = (supObj.total_60 || 0) + q;
             supObj.total_60_amt = (supObj.total_60_amt || 0) + amt;
           }
        };

        if (targetTCs.length === 1) {
           const tc = targetTCs[0];
           if (!supplyBilledMap.has(tc)) supplyBilledMap.set(tc, getSupInit());
           const supObj = supplyBilledMap.get(tc)!;
           const cKey = lineCirc.includes('solan') ? 'solan' : (lineCirc.includes('rampur') ? 'rampur' : (lineCirc.includes('rohru') ? 'rohru' : 'nahan'));
           applyQty(supObj, cKey, qty, lineAmt);
        } else if (targetTCs.length > 1) {
           let totalLoaQty = 0;
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 if (lineCirc.includes('solan')) totalLoaQty += grp.solanLoaQty;
                 else if (lineCirc.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
                 else totalLoaQty += grp.nahanLoaQty;
              }
           });
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 const myLoa = lineCirc.includes('solan') ? grp.solanLoaQty : (lineCirc.includes('rampur') ? grp.rampurLoaQty : (lineCirc.includes('rohru') ? grp.rohruLoaQty : grp.nahanLoaQty));
                 const distQ = totalLoaQty > 0 ? (qty * (myLoa / totalLoaQty)) : (qty / targetTCs.length);
                 const distAmt = totalLoaQty > 0 ? (lineAmt * (myLoa / totalLoaQty)) : (lineAmt / targetTCs.length);
                 if (!supplyBilledMap.has(tc)) supplyBilledMap.set(tc, getSupInit());
                 const supObj = supplyBilledMap.get(tc)!;
                 const cKey = lineCirc.includes('solan') ? 'solan' : (lineCirc.includes('rampur') ? 'rampur' : (lineCirc.includes('rohru') ? 'rohru' : 'nahan'));
                 applyQty(supObj, cKey, distQ, distAmt);
              }
           });
        }
      }
    });
  });

  // 6. WIP Consumed
  const wipConsumedMap = new Map<string, Record<string, number>>();
  wips.forEach(doc => {
    const docCirc = ((doc as any).circle || '').toLowerCase();
    ((doc as any).items || []).forEach((line: any) => {
      const qty = Number(line.approvedQty || line.claimedQty || 0);
      if (qty > 0) {
        const lineCirc = (line.circle || docCirc || '').toLowerCase();
        const targetTCs = getTargetTempCodes(line.itemId, line.tempCode, line.loaSerialNo || line.loaSrNo || line.sku, line.package || (doc as any).package, lineCirc);
        if (targetTCs.length === 1) {
           const tc = targetTCs[0];
           if (!wipConsumedMap.has(tc)) wipConsumedMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
           const obj = wipConsumedMap.get(tc)!;
           if (lineCirc.includes('solan')) obj.solan += qty;
           else if (lineCirc.includes('nahan')) obj.nahan += qty;
           else if (lineCirc.includes('rampur')) obj.rampur += qty;
           else if (lineCirc.includes('rohru')) obj.rohru += qty;
           else obj.nahan += qty;
        } else if (targetTCs.length > 1) {
           let totalLoaQty = 0;
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 if (lineCirc.includes('solan')) totalLoaQty += grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) totalLoaQty += grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
              }
           });
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 let myLoaQty = 0;
                 if (lineCirc.includes('solan')) myLoaQty = grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) myLoaQty = grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) myLoaQty = grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) myLoaQty = grp.rohruLoaQty;
                 
                 const distributedQty = totalLoaQty > 0 ? (qty * (myLoaQty / totalLoaQty)) : (qty / targetTCs.length);
                 if (!wipConsumedMap.has(tc)) wipConsumedMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
                 const obj = wipConsumedMap.get(tc)!;
                 if (lineCirc.includes('solan')) obj.solan += distributedQty;
                 else if (lineCirc.includes('nahan')) obj.nahan += distributedQty;
                 else if (lineCirc.includes('rampur')) obj.rampur += distributedQty;
                 else if (lineCirc.includes('rohru')) obj.rohru += distributedQty;
                 else obj.nahan += distributedQty;
              }
           });
        }
      }
    });
  });

  // 7. WIP Required
  const wipRequiredMap = new Map<string, Record<string, number>>();
  wipReqs.forEach(doc => {
    const docCirc = ((doc as any).circle || '').toLowerCase();
    ((doc as any).items || []).forEach((line: any) => {
      const qty = Number(line.approvedQty || line.claimedQty || 0);
      if (qty > 0) {
        const lineCirc = (line.circle || docCirc || '').toLowerCase();
        const targetTCs = getTargetTempCodes(line.itemId, line.tempCode, line.loaSerialNo || line.loaSrNo || line.sku, line.package || (doc as any).package, lineCirc);
        if (targetTCs.length === 1) {
           const tc = targetTCs[0];
           if (!wipRequiredMap.has(tc)) wipRequiredMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
           const obj = wipRequiredMap.get(tc)!;
           if (lineCirc.includes('solan')) obj.solan += qty;
           else if (lineCirc.includes('nahan')) obj.nahan += qty;
           else if (lineCirc.includes('rampur')) obj.rampur += qty;
           else if (lineCirc.includes('rohru')) obj.rohru += qty;
           else obj.nahan += qty;
        } else if (targetTCs.length > 1) {
           let totalLoaQty = 0;
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 if (lineCirc.includes('solan')) totalLoaQty += grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) totalLoaQty += grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) totalLoaQty += grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) totalLoaQty += grp.rohruLoaQty;
              }
           });
           targetTCs.forEach(tc => {
              const grp = groupedItemsMap.get(tc);
              if (grp) {
                 let myLoaQty = 0;
                 if (lineCirc.includes('solan')) myLoaQty = grp.solanLoaQty;
                 else if (lineCirc.includes('nahan')) myLoaQty = grp.nahanLoaQty;
                 else if (lineCirc.includes('rampur')) myLoaQty = grp.rampurLoaQty;
                 else if (lineCirc.includes('rohru')) myLoaQty = grp.rohruLoaQty;
                 
                 const distributedQty = totalLoaQty > 0 ? (qty * (myLoaQty / totalLoaQty)) : (qty / targetTCs.length);
                 if (!wipRequiredMap.has(tc)) wipRequiredMap.set(tc, { solan: 0, nahan: 0, rampur: 0, rohru: 0 });
                 const obj = wipRequiredMap.get(tc)!;
                 if (lineCirc.includes('solan')) obj.solan += distributedQty;
                 else if (lineCirc.includes('nahan')) obj.nahan += distributedQty;
                 else if (lineCirc.includes('rampur')) obj.rampur += distributedQty;
                 else if (lineCirc.includes('rohru')) obj.rohru += distributedQty;
                 else obj.nahan += distributedQty;
              }
           });
        }
      }
    });
  });

  // Build matrix rows for grouped items
  const matrixRows = Array.from(groupedItemsMap.entries()).map(([groupKey, grp], idx) => {
    const tc = grp.tempCode;
    const tempNum = Number(tc);
    const itemName = grp.itemName || 'Unnamed Item';
    const itemCircle = (grp.circle || '').toUpperCase();

    const nahanLoaQty = grp.nahanLoaQty;
    const nahanBomQty = grp.nahanBomQty;
    const solanLoaQty = grp.solanLoaQty;
    const solanBomQty = grp.solanBomQty;
    const rampurLoaQty = grp.rampurLoaQty;
    const rampurBomQty = grp.rampurBomQty;
    const rohruLoaQty = grp.rohruLoaQty;
    const rohruBomQty = grp.rohruBomQty;

    const diObj = diMap.get(groupKey) || { solan: 0, nahan: 0, rampur: 0, rohru: 0 };
    const invObj = inwardMap.get(groupKey) || { solan: 0, nahan: 0, rampur: 0, rohru: 0 };
    const invQtyObj = invQtyMap.get(groupKey) || { solan: 0, nahan: 0, rampur: 0, rohru: 0 };
    const mhrovObj = mhrovMap.get(groupKey) || { solan: 0, nahan: 0, rampur: 0, rohru: 0 };
    const minObj = minMap.get(groupKey) || { solan: 0, nahan: 0, rampur: 0, rohru: 0 };
    const imcObj = imcMap.get(groupKey) || { solan: 0, nahan: 0, rampur: 0, rohru: 0 };
    const supObj = supplyBilledMap.get(groupKey) || getSupInit();
    const erecObj = erectionMap.get(groupKey) || getErecInit();
    const contObj = contractorBillMap.get(groupKey) || getContInit();
    const wipConsObj = wipConsumedMap.get(groupKey) || { solan: 0, nahan: 0, rampur: 0, rohru: 0 };
    const wipReqObj = wipRequiredMap.get(groupKey) || { solan: 0, nahan: 0, rampur: 0, rohru: 0 };

    const tCirc = targCircArray.map(c => c.toUpperCase());
    const evalCircle = (tCirc.length === 0 || tCirc.includes('ALL')) ? [itemCircle.toUpperCase()] : tCirc;

    let targetLoa = 0;
    let targetBom = 0;
    let targetDi = 0;
    let targetInward = 0;
    let targetMhrov = 0;
    let targetMin = 0;
    let targetImc = 0;
    let targetSupBilled = 0;
    let targetErecBilled = 0;

    const includesCirc = (c: string) => evalCircle.some(ec => ec.includes(c));

    if (includesCirc('SOLAN')) {
      targetLoa += solanLoaQty; targetBom += solanBomQty; targetDi += diObj.solan; targetInward += invObj.solan; targetMhrov += mhrovObj.solan; targetMin += minObj.solan; targetImc += imcObj.solan; targetSupBilled += supObj.solan; targetErecBilled += erecObj.solan;
    }
    if (includesCirc('NAHAN')) {
      targetLoa += nahanLoaQty; targetBom += nahanBomQty; targetDi += diObj.nahan; targetInward += invObj.nahan; targetMhrov += mhrovObj.nahan; targetMin += minObj.nahan; targetImc += imcObj.nahan; targetSupBilled += supObj.nahan; targetErecBilled += erecObj.nahan;
    }
    if (includesCirc('RAMPUR')) {
      targetLoa += rampurLoaQty; targetBom += rampurBomQty; targetDi += diObj.rampur; targetInward += invObj.rampur; targetMhrov += mhrovObj.rampur; targetMin += minObj.rampur; targetImc += imcObj.rampur; targetSupBilled += supObj.rampur; targetErecBilled += erecObj.rampur;
    }
    if (includesCirc('ROHRU')) {
      targetLoa += rohruLoaQty; targetBom += rohruBomQty; targetDi += diObj.rohru; targetInward += invObj.rohru; targetMhrov += mhrovObj.rohru; targetMin += minObj.rohru; targetImc += imcObj.rohru; targetSupBilled += supObj.rohru; targetErecBilled += erecObj.rohru;
    }

    const balDiLoa = targetLoa - targetDi;
    const balDiBom = targetBom - targetDi;
    const balMrn = targetDi - targetInward;
    const balMhrov = targetInward - targetMhrov;
    const balImc = targetMhrov - targetMin;
    const balSupplyBill = targetInward - targetSupBilled;
    const balErectionBill = targetImc - targetErecBilled;

    const allBalances = {
      solan: {
        diVsLoa: solanLoaQty - diObj.solan,
        diVsBom: solanBomQty - diObj.solan,
        mrn: diObj.solan - invObj.solan,
        mhrov: invObj.solan - mhrovObj.solan,
        imc: mhrovObj.solan - minObj.solan,
        supplyBill: invObj.solan - supObj.solan,
        erectionBill: imcObj.solan - erecObj.solan
      },
      nahan: {
        diVsLoa: nahanLoaQty - diObj.nahan,
        diVsBom: nahanBomQty - diObj.nahan,
        mrn: diObj.nahan - invObj.nahan,
        mhrov: invObj.nahan - mhrovObj.nahan,
        imc: mhrovObj.nahan - minObj.nahan,
        supplyBill: invObj.nahan - supObj.nahan,
        erectionBill: imcObj.nahan - erecObj.nahan
      },
      rampur: {
        diVsLoa: rampurLoaQty - diObj.rampur,
        diVsBom: rampurBomQty - diObj.rampur,
        mrn: diObj.rampur - invObj.rampur,
        mhrov: invObj.rampur - mhrovObj.rampur,
        imc: mhrovObj.rampur - minObj.rampur,
        supplyBill: invObj.rampur - supObj.rampur,
        erectionBill: imcObj.rampur - erecObj.rampur
      },
      rohru: {
        diVsLoa: rohruLoaQty - diObj.rohru,
        diVsBom: rohruBomQty - diObj.rohru,
        mrn: diObj.rohru - invObj.rohru,
        mhrov: invObj.rohru - mhrovObj.rohru,
        imc: mhrovObj.rohru - minObj.rohru,
        supplyBill: invObj.rohru - supObj.rohru,
        erectionBill: imcObj.rohru - erecObj.rohru
      }
    };

    return {
      _id: grp.itemIds[0],
      itemId: grp.itemIds[0],
      tempNum: isNaN(tempNum) ? 999999 : tempNum,
      srNo: idx + 1,
      loaSerialNo: grp.loaSerialNo,
      tempCode: tc,
      itemName,
      unit: grp.unit || 'NOS',
      rate: grp.rate || 0,
      package: grp.package,
      circle: grp.circle,
      invQty: invQtyObj.nahan + invQtyObj.solan + invQtyObj.rampur + invQtyObj.rohru,

      // Flat LOA & BOM
      solanLoaQty,
      solanBomQty,
      nahanLoaQty,
      nahanBomQty,
      rampurLoaQty,
      rampurBomQty,
      rohruLoaQty,
      rohruBomQty,

      // Flat DI
      dispatchedNahan: diObj.nahan,
      dispatchedSolan: diObj.solan,
      dispatchedRampur: diObj.rampur,
      dispatchedRohru: diObj.rohru,

      // Flat Inward
      inwardNahan: invObj.nahan,
      inwardSolan: invObj.solan,
      inwardRampur: invObj.rampur,
      inwardRohru: invObj.rohru,
      
      // Flat MHROV
      mhrovNahan: mhrovObj.nahan,
      mhrovSolan: mhrovObj.solan,
      mhrovRampur: mhrovObj.rampur,
      mhrovRohru: mhrovObj.rohru,

      // Flat MIN
      minNahan: minObj.nahan,
      minSolan: minObj.solan,
      minRampur: minObj.rampur,
      minRohru: minObj.rohru,

      // Flat IMC
      imcNahan: imcObj.nahan,
      imcSolan: imcObj.solan,
      imcRampur: imcObj.rampur,
      imcRohru: imcObj.rohru,

      // Flat Supply Billed
      supplyBilledNahan: supObj.nahan,
      supplyBilledSolan: supObj.solan,
      supplyBilledRampur: supObj.rampur,
      supplyBilledRohru: supObj.rohru,

      supplyBilledNahan_60: supObj.nahan_60,
      supplyBilledSolan_60: supObj.solan_60,
      supplyBilledRampur_60: supObj.rampur_60,
      supplyBilledRohru_60: supObj.rohru_60,

      supplyBilledNahan_30: supObj.nahan_30,
      supplyBilledSolan_30: supObj.solan_30,
      supplyBilledRampur_30: supObj.rampur_30,
      supplyBilledRohru_30: supObj.rohru_30,

      supplyBilledNahan_10: supObj.nahan_10,
      supplyBilledSolan_10: supObj.solan_10,
      supplyBilledRampur_10: supObj.rampur_10,
      supplyBilledRohru_10: supObj.rohru_10,

      // Flat Supply Billed Amounts & Milestones
      supplyBilled_60: supObj.total_60 || ((supObj.solan_60 || 0) + (supObj.nahan_60 || 0) + (supObj.rampur_60 || 0) + (supObj.rohru_60 || 0)),
      supplyBilled_30: supObj.total_30 || ((supObj.solan_30 || 0) + (supObj.nahan_30 || 0) + (supObj.rampur_30 || 0) + (supObj.rohru_30 || 0)),
      supplyBilled_10: supObj.total_10 || ((supObj.solan_10 || 0) + (supObj.nahan_10 || 0) + (supObj.rampur_10 || 0) + (supObj.rohru_10 || 0)),
      supplyBilledAmount_60: supObj.total_60_amt || ((supObj.solan_60_amt || 0) + (supObj.nahan_60_amt || 0) + (supObj.rampur_60_amt || 0) + (supObj.rohru_60_amt || 0)),
      supplyBilledAmount_30: supObj.total_30_amt || ((supObj.solan_30_amt || 0) + (supObj.nahan_30_amt || 0) + (supObj.rampur_30_amt || 0) + (supObj.rohru_30_amt || 0)),
      supplyBilledAmount_10: supObj.total_10_amt || ((supObj.solan_10_amt || 0) + (supObj.nahan_10_amt || 0) + (supObj.rampur_10_amt || 0) + (supObj.rohru_10_amt || 0)),
      supplyBilledAmountNahan: supObj.nahan_amt,
      supplyBilledAmountSolan: supObj.solan_amt,
      supplyBilledAmountRampur: supObj.rampur_amt,
      supplyBilledAmountRohru: supObj.rohru_amt,
      supplyBilledAmount: supObj.total_amt || ((supObj.solan_amt || 0) + (supObj.nahan_amt || 0) + (supObj.rampur_amt || 0) + (supObj.rohru_amt || 0)),

      // Flat Erection Billed
      erectionBilled_90: erecObj.total_90 || ((erecObj.solan_90 || 0) + (erecObj.nahan_90 || 0) + (erecObj.rampur_90 || 0) + (erecObj.rohru_90 || 0)),
      erectionBilled_10: erecObj.total_10 || ((erecObj.solan_10 || 0) + (erecObj.nahan_10 || 0) + (erecObj.rampur_10 || 0) + (erecObj.rohru_10 || 0)),
      erectionBilledAmount_90: erecObj.total_90_amt || ((erecObj.solan_90_amt || 0) + (erecObj.nahan_90_amt || 0) + (erecObj.rampur_90_amt || 0) + (erecObj.rohru_90_amt || 0)),
      erectionBilledAmount_10: erecObj.total_10_amt || ((erecObj.solan_10_amt || 0) + (erecObj.nahan_10_amt || 0) + (erecObj.rampur_10_amt || 0) + (erecObj.rohru_10_amt || 0)),
      erectionBilledAmount: erecObj.total_amt || ((erecObj.solan_amt || 0) + (erecObj.nahan_amt || 0) + (erecObj.rampur_amt || 0) + (erecObj.rohru_amt || 0)),

      erectionBilledNahan: erecObj.nahan,
      erectionBilledSolan: erecObj.solan,
      erectionBilledRampur: erecObj.rampur,
      erectionBilledRohru: erecObj.rohru,

      erectionBilledNahan_90: erecObj.nahan_90,
      erectionBilledSolan_90: erecObj.solan_90,
      erectionBilledRampur_90: erecObj.rampur_90,
      erectionBilledRohru_90: erecObj.rohru_90,
      
      erectionBilledNahan_10: erecObj.nahan_10,
      erectionBilledSolan_10: erecObj.solan_10,
      erectionBilledRampur_10: erecObj.rampur_10,
      erectionBilledRohru_10: erecObj.rohru_10,

      // Contractor Bills
      contractorBilledQty: contObj.total_qty || ((contObj.solan || 0) + (contObj.nahan || 0) + (contObj.rampur || 0) + (contObj.rohru || 0)),
      contractorBilledAmount: contObj.total_amt || ((contObj.solan_amt || 0) + (contObj.nahan_amt || 0) + (contObj.rampur_amt || 0) + (contObj.rohru_amt || 0)),

      // Flat WIP Consumed
      wipConsumedNahan: wipConsObj.nahan,
      wipConsumedSolan: wipConsObj.solan,
      wipConsumedRampur: wipConsObj.rampur,
      wipConsumedRohru: wipConsObj.rohru,

      // Flat WIP Required
      wipRequiredNahan: wipReqObj.nahan,
      wipRequiredSolan: wipReqObj.solan,
      wipRequiredRampur: wipReqObj.rampur,
      wipRequiredRohru: wipReqObj.rohru,

      // Flat Balances
      balDiLoa,
      balDiBom,
      balMrn,
      balMhrov,
      balImc,
      balSupplyBill,
      balErectionBill,

      // Nested objects
      loaQuantities: { nahan: nahanLoaQty, solan: solanLoaQty, rampur: rampurLoaQty, rohru: rohruLoaQty },
      bomQuantities: { nahan: nahanBomQty, solan: solanBomQty, rampur: rampurBomQty, rohru: rohruBomQty },
      dispatched: diObj,
      inward: invObj,
      mhrov: mhrovObj,
      min: minObj,
      imc: imcObj,
      supplyBilled: supObj,
      erectionBilled: erecObj,
      wipConsumed: wipConsObj,
      wipRequired: wipReqObj,
      balances: {
        diVsLoa: balDiLoa,
        diVsBom: balDiBom,
        mrn: balMrn,
        mhrov: balMhrov,
        imc: balImc,
        supplyBill: balSupplyBill,
        erectionBill: balErectionBill
      },
      allBalances
    };
  });

  // Sort by temp code numerical order
  matrixRows.sort((a, b) => a.tempNum - b.tempNum);
  matrixRows.forEach((r, i) => r.srNo = i + 1);

  return matrixRows;
}

/**
 * GET /api/v1/reports/item-matrix-summary
 */
export const getItemMatrixSummary = asyncHandler(async (req: Request, res: Response) => {
  const { package: pkg, circle, targetCircle, search, page, limit } = req.query;

  const rows = await computeItemMatrixSummary({
    package: req.query.package as any,
    circle: req.query.circle as any,
    targetCircle: req.query.targetCircle as any,
    search: search as string
  });

  let paginatedRows = rows;
  const pageNum = parseInt(page as string);
  const limitNum = parseInt(limit as string);

  if (pageNum && limitNum) {
    const skip = (pageNum - 1) * limitNum;
    paginatedRows = rows.slice(skip, skip + limitNum);
  }

  res.status(200).json(new ApiResponse(200, {
    items: paginatedRows,
    pagination: {
      totalItems: rows.length,
      currentPage: pageNum || 1,
      limit: limitNum || rows.length,
      totalPages: limitNum ? Math.ceil(rows.length / limitNum) : 1
    }
  }, 'Item matrix summary fetched successfully'));
});

/**
 * Store Contractor Summary (FROM CIRCLE STORE - Contractor Wise)
 */
export const getStoreContractorSummary = asyncHandler(async (req: Request, res: Response) => {
  const { contractorName, circle, store, package: pkg, loaSrNo, itemName, tempCode, hideZero, page = '1', limit = '50' } = req.query;

  const pageNum = parseInt(page as string, 10) || 1;
  const limitNum = parseInt(limit as string, 10) || 50;

  // 1. Fetch distinct contractors list for dropdown
  let transLocMatchForDropdown = store && store !== 'all' ? store : (circle && circle !== 'all' ? circle : null);
  const dropdownFilter: any = {};
  if (transLocMatchForDropdown) {
    const expanded = expandCircle(transLocMatchForDropdown as string);
    const cMatch = expanded && expanded.length > 0 ? expanded.join('|') : transLocMatchForDropdown.toString().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cRegex = new RegExp(`(${cMatch})`, 'i');
    dropdownFilter.$or = [
      { location: cRegex },
      { circle: cRegex },
      { subcircle: cRegex },
      { division: cRegex },
      { 'lineItems.circle': cRegex }
    ];
  }

  const [assignContractors, returnContractors, assignContractorIds, returnContractorIds] = await Promise.all([
    ContractorAssignment.distinct('contractorFarmName', dropdownFilter),
    ContractorReturn.distinct('contractorFarmName', dropdownFilter),
    ContractorAssignment.distinct('contractorId', dropdownFilter),
    ContractorReturn.distinct('contractorId', dropdownFilter)
  ]);
  const allLinkedIds = Array.from(new Set([...assignContractorIds, ...returnContractorIds].filter(Boolean)));
  const linkedContractorDocs = allLinkedIds.length > 0
    ? await Contractor.find({ _id: { $in: allLinkedIds } }).select('name farmName dynamicData').lean()
    : [];
  const linkedContractorNames = linkedContractorDocs.map((c: any) =>
    c.dynamicData?.companyName ||
    c.dynamicData?.displayName ||
    c.dynamicData?.contractorName ||
    c.dynamicData?.firmName ||
    c.dynamicData?.name ||
    c.farmName ||
    c.name ||
    ''
  );
  const contractorList = Array.from(
    new Set(
      [...assignContractors, ...returnContractors, ...linkedContractorNames]
        .map(n => String(n || '').trim())
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));

  // 2. Filter master items by circle and search
  const itemFilter: any = { isDeleted: { $ne: true } };

  if (transLocMatchForDropdown) {
    const expanded = expandCircle(transLocMatchForDropdown as string);
    const cMatch = expanded && expanded.length > 0 ? expanded.join('|') : transLocMatchForDropdown.toString().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cRegex = new RegExp(`^(${cMatch})$`, 'i');
    itemFilter['dynamicData.circle'] = cRegex;
  }
  const andConditions: any[] = [];
  
  if (loaSrNo) {
    const s = loaSrNo.toString().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    andConditions.push({
      $or: [
        { 'dynamicData.loaSerialNo': { $regex: s, $options: 'i' } },
        { 'dynamicData.sku': { $regex: s, $options: 'i' } }
      ]
    });
  }
  if (itemName) {
    const s = itemName.toString().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    andConditions.push({ 'dynamicData.name': { $regex: s, $options: 'i' } });
  }
  if (tempCode) {
    andConditions.push({ 'dynamicData.tempCode': tempCode.toString().trim() });
  }

  if (andConditions.length > 0) {
    itemFilter.$and = andConditions;
  }

  const items = await Item.find(itemFilter).lean();

  // Group master items by LOA Sr No or TempCode depending on contractor selection
  const isAllContractors = !contractorName || contractorName === 'all';
  const groupMap = new Map<string, any>();
  const itemIdToKeyMap = new Map<string, string>();
  const tempCodeToKeyMap = new Map<string, Set<string>>();

  items.forEach(it => {
    const d = it.dynamicData || {};
    const tc = String(d.tempCode || it.tempCode || '').trim();
    const tempNum = Number(tc);
    const hasValidTemp = !isNaN(tempNum) && tempNum > 0;
    const name = String(d.name || d.itemName || d.description || it.name || '').trim();
    const loaSrVal = String(d.loaSerialNo || d.loaSrNo || d.sku || it.sku || '').trim();
    
    const defaultLoaSr = loaSrVal || tc || it._id.toString();

    const itemCircle = String(d.circle || it.circle || '').trim().toLowerCase();
    let groupKey = defaultLoaSr;
    if (isAllContractors) {
      groupKey = hasValidTemp ? `TEMP_${tc}_${itemCircle}` : `NAME_${name.toLowerCase()}_${itemCircle}`;
    }

    if (!groupMap.has(groupKey)) {
      groupMap.set(groupKey, {
        loaSerialNo: isAllContractors ? '-' : defaultLoaSr,
        tempCode: tc || '-',
        tempNum: hasValidTemp ? tempNum : 999999,
        itemName: name,
        unit: String(d.unit || it.unit || 'NOS').trim(),
        package: String(d.package || it.package || '').trim(),
        circle: String(d.circle || it.circle || '').trim(),
        itemIds: new Set<string>(),
        totalIssuedQty: 0,
        totalReturnQty: 0,
        totalBalanceQty: 0,
        totalJmcDone: 0,
        totalWipConsumed: 0,
        contractorBalance: 0,
      });
    }

    const grp = groupMap.get(groupKey)!;
    grp.itemIds.add(it._id.toString());
    itemIdToKeyMap.set(it._id.toString(), groupKey);
    
    if (tc) {
      if (!tempCodeToKeyMap.has(tc)) {
        tempCodeToKeyMap.set(tc, new Set<string>());
      }
      tempCodeToKeyMap.get(tc)!.add(groupKey);
    }

    if (!grp.itemName && name) grp.itemName = name;
    if (!grp.tempCode && tc) grp.tempCode = tc;
  });

  const getTargetKeys = (lineItemId: any, lineTempCode: any, lineLoaSrNo?: any, lineCircle?: string): string[] => {
    const keys = new Set<string>();
    const idStr = lineItemId ? lineItemId.toString() : '';
    const tc = String(lineTempCode || '').trim();
    
    // Exact ID Match (fast path)
    if (idStr && itemIdToKeyMap.has(idStr)) {
      keys.add(itemIdToKeyMap.get(idStr)!);
      return Array.from(keys);
    }
    
    const loaSr = String(lineLoaSrNo || '').trim();
    if (loaSr && groupMap.has(loaSr)) {
      const grp = groupMap.get(loaSr);
      if (!tc || !grp?.tempCode || grp.tempCode === '-' || grp.tempCode === tc) {
        keys.add(loaSr);
        return Array.from(keys);
      }
    }
    
    if (tc) {
      const cleanLineCircle = String(lineCircle || '').trim().toLowerCase();
      
      if (isAllContractors) {
        // Only target the specific circle group if known
        if (cleanLineCircle) {
           const specificKey = `TEMP_${tc}_${cleanLineCircle}`;
           if (groupMap.has(specificKey)) {
             keys.add(specificKey);
             return Array.from(keys);
           }
        }
        
        // Fallback: pick a single matching group so quantities are never multiplied across circles
        if (tempCodeToKeyMap.has(tc)) {
          const candidates = Array.from(tempCodeToKeyMap.get(tc)!);
          if (candidates.length > 0) keys.add(candidates[0]);
        }
      } else {
        // Specific contractor: pick a single LOA (preferring one with issued qty) so quantities are never multiplied across all LOAs of the same tempCode
        if (tempCodeToKeyMap.has(tc)) {
          const candidates = Array.from(tempCodeToKeyMap.get(tc)!);
          const issuedMatch = candidates.find(k => (groupMap.get(k)?.totalIssuedQty || 0) > 0);
          if (issuedMatch) {
            keys.add(issuedMatch);
          } else if (candidates.length > 0) {
            keys.add(candidates[0]);
          }
        }
      }
    }
    return Array.from(keys);
  };

  const ensureFallbackGroup = (line: any, docCirc: any, docPkg: any): string | null => {
    const tc = String(line.tempCode || '').trim();
    const tempNum = Number(tc);
    const hasValidTemp = !isNaN(tempNum) && tempNum > 0;
    const name = String(line.itemName || line.description || line.name || 'Unknown Item').trim();
    const loaSr = String(line.loaSrNo || line.loaSerialNo || line.sku || '').trim();

    if (loaSrNo && !loaSr.toLowerCase().includes(loaSrNo.toString().trim().toLowerCase())) return null;
    if (itemName && !name.toLowerCase().includes(itemName.toString().trim().toLowerCase())) return null;
    if (tempCode && tc !== tempCode.toString().trim()) return null;

    const fallbackCircle = String(docCirc || line.circle || (circle && circle !== 'all' ? circle : '') || '').trim();
    const itemCircle = fallbackCircle.toLowerCase();
    const defaultLoaSr = loaSr || tc || (line.itemId ? line.itemId.toString() : name);

    let groupKey = defaultLoaSr;
    if (isAllContractors) {
      groupKey = hasValidTemp ? `TEMP_${tc}_${itemCircle}` : `NAME_${name.toLowerCase()}_${itemCircle}`;
    }

    if (!groupMap.has(groupKey)) {
      groupMap.set(groupKey, {
        loaSerialNo: isAllContractors ? '-' : defaultLoaSr,
        tempCode: tc || '-',
        tempNum: hasValidTemp ? tempNum : 999999,
        itemName: name,
        unit: String(line.unit || 'NOS').trim(),
        package: String(docPkg || line.package || '').trim(),
        circle: fallbackCircle,
        itemIds: new Set<string>(),
        totalIssuedQty: 0,
        totalReturnQty: 0,
        totalBalanceQty: 0,
        totalJmcDone: 0,
        totalWipConsumed: 0,
        contractorBalance: 0,
      });
    }

    const grp = groupMap.get(groupKey)!;
    if (line.itemId) {
      const idStr = line.itemId.toString();
      grp.itemIds.add(idStr);
      itemIdToKeyMap.set(idStr, groupKey);
    }
    if (tc) {
      if (!tempCodeToKeyMap.has(tc)) tempCodeToKeyMap.set(tc, new Set<string>());
      tempCodeToKeyMap.get(tc)!.add(groupKey);
    }
    return groupKey;
  };

  // 3. Aggregate Contractor Assignments (Issued Qty)
  const assignFilter: any = { status: { $ne: 'Cancelled' } };
  const assignAnd: any[] = [];
  let matchingContractorIds: any[] = [];
  let contractorNameRegex: RegExp | null = null;

  if (contractorName && contractorName !== 'all') {
    const escapedCName = contractorName.toString().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    contractorNameRegex = new RegExp(`^${escapedCName}$`, 'i');
    const matchedContractors = await Contractor.find({
      $or: [
        { name: contractorNameRegex },
        { farmName: contractorNameRegex },
        { 'dynamicData.displayName': contractorNameRegex },
        { 'dynamicData.companyName': contractorNameRegex },
        { 'dynamicData.contractorName': contractorNameRegex },
        { 'dynamicData.firmName': contractorNameRegex },
        { 'dynamicData.name': contractorNameRegex }
      ]
    }).select('_id').lean();
    matchingContractorIds = matchedContractors.map(c => c._id);

    assignAnd.push({
      $or: [
        { contractorFarmName: contractorNameRegex },
        ...(matchingContractorIds.length > 0 ? [{ contractorId: { $in: matchingContractorIds } }] : [])
      ]
    });
  }
  let transLocMatch = store && store !== 'all' ? store : (circle && circle !== 'all' ? circle : null);
  if (transLocMatch) {
    const expanded = expandCircle(transLocMatch as string);
    const cMatch = expanded && expanded.length > 0 ? expanded.join('|') : transLocMatch.toString().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cRegex = new RegExp(`(${cMatch})`, 'i');
    assignAnd.push({
      $or: [
        { location: cRegex },
        { circle: cRegex },
        { subcircle: cRegex },
        { division: cRegex },
        { 'lineItems.circle': cRegex }
      ]
    });
  }
  if (assignAnd.length > 0) {
    assignFilter.$and = assignAnd;
  }
  // Package filter moved to end to filter master items instead of DB querying (since DB might lack package field)

  const matchesSearchFilters = (lineTc: string, lineLoa: string, lineName: string) => {
    if (tempCode && lineTc !== tempCode.toString().trim()) return false;
    if (loaSrNo && !lineLoa.toLowerCase().includes(loaSrNo.toString().trim().toLowerCase())) return false;
    if (itemName && !lineName.toLowerCase().includes(itemName.toString().trim().toLowerCase())) return false;
    return true;
  };

  const assignments = await ContractorAssignment.find(assignFilter).lean();
  assignments.forEach(doc => {
    const docCirc = doc.location || doc.circle;
    const docPkg = doc.package;

    (doc.lineItems || []).forEach((line: any) => {
      const qty = Number(line.quantity ?? line.demandQty ?? 0);
      if (qty > 0) {
        let targetKeys = getTargetKeys(line.itemId, line.tempCode, line.loaSrNo || line.loaSerialNo || line.sku, docCirc || line.circle);
        if (targetKeys.length === 0) {
          const fk = ensureFallbackGroup(line, docCirc || line.circle, docPkg || line.package);
          if (fk) targetKeys = [fk];
        }
        targetKeys.forEach(key => {
          if (groupMap.has(key)) {
            const grp = groupMap.get(key)!;
            grp.totalIssuedQty += qty;
            if (!grp.circle && docCirc) grp.circle = docCirc;
            else if (!grp.circle && line.circle) grp.circle = line.circle;
            if (!grp.package && docPkg) grp.package = docPkg;
            else if (!grp.package && line.package) grp.package = line.package;
          }
        });
      }
    });
  });

  // 4. Aggregate Contractor Returns (Returned Qty)
  const returnFilter: any = {};
  const returnAnd: any[] = [];
  if (contractorNameRegex) {
    returnAnd.push({
      $or: [
        { contractorFarmName: contractorNameRegex },
        ...(matchingContractorIds.length > 0 ? [{ contractorId: { $in: matchingContractorIds } }] : [])
      ]
    });
  }
  if (transLocMatch) {
    const expanded = expandCircle(transLocMatch as string);
    const cMatch = expanded && expanded.length > 0 ? expanded.join('|') : transLocMatch.toString().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cRegex = new RegExp(`(${cMatch})`, 'i');
    returnAnd.push({
      $or: [
        { store: cRegex },
        { circle: cRegex },
        { subcircle: cRegex },
        { division: cRegex }
      ]
    });
  }
  if (returnAnd.length > 0) {
    returnFilter.$and = returnAnd;
  }

  const returns = await ContractorReturn.find(returnFilter).lean();
  returns.forEach(doc => {
    (doc.lineItems || doc.items || []).forEach((line: any) => {
      const qty = Number(line.quantity || 0);
      if (qty > 0) {
        let targetKeys = getTargetKeys(line.itemId, line.tempCode, line.loaSerialNo || line.sku, doc.circle || doc.store || line.circle);
        if (targetKeys.length === 0) {
          const fk = ensureFallbackGroup(line, doc.circle || doc.store || line.circle, doc.package || line.package);
          if (fk) targetKeys = [fk];
        }
        targetKeys.forEach(key => {
          if (groupMap.has(key)) {
            groupMap.get(key)!.totalReturnQty += qty;
          }
        });
      }
    });
  });

  // 5. Aggregate JMC Register & WIP Consumed for Contractor Balance
  const jmcWipFilter: any = { status: { $ne: 'Rejected' } };
  const jmcWipAnd: any[] = [];
  if (contractorNameRegex) {
    jmcWipAnd.push({
      $or: [
        { contractorName: contractorNameRegex },
        ...(matchingContractorIds.length > 0 ? [{ contractorId: { $in: matchingContractorIds } }] : [])
      ]
    });
  }
  if (transLocMatch) {
    const expanded = expandCircle(transLocMatch as string);
    const cMatch = expanded && expanded.length > 0 ? expanded.join('|') : transLocMatch.toString().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cRegex = new RegExp(`(${cMatch})`, 'i');
    jmcWipAnd.push({
      $or: [
        { circle: cRegex },
        { subcircle: cRegex },
        { division: cRegex }
      ]
    });
  }
  if (jmcWipAnd.length > 0) {
    jmcWipFilter.$and = jmcWipAnd;
  }

  const [jmcs, wips] = await Promise.all([
    JmcRegister.find({ ...jmcWipFilter, status: { $in: ['Approved', 'Submitted', 'Pending PD Approval', 'Pending PM Approval', 'Billed', 'Partially Billed'] } }).lean(),
    WipRegister.find(jmcWipFilter).lean()
  ]);

  jmcs.forEach((doc: any) => {
    (doc.items || []).forEach((line: any) => {
      const qty = Number(line.approvedQty) > 0 ? Number(line.approvedQty) : Number(line.claimedQty || 0);
      if (qty > 0) {
        const targetKeys = getTargetKeys(line.itemId, line.tempCode, line.loaSerialNo || line.loaSrNo || line.sku, doc.circle || line.circle);
        targetKeys.forEach(key => {
          if (groupMap.has(key)) {
            groupMap.get(key)!.totalJmcDone += qty;
          }
        });
      }
    });
  });

  wips.forEach((doc: any) => {
    (doc.items || []).forEach((line: any) => {
      const qty = Number(line.approvedQty) > 0 ? Number(line.approvedQty) : Number(line.claimedQty || 0);
      if (qty > 0) {
        const targetKeys = getTargetKeys(line.itemId, line.tempCode, line.loaSerialNo || line.loaSrNo || line.sku, doc.circle || line.circle);
        targetKeys.forEach(key => {
          if (groupMap.has(key)) {
            groupMap.get(key)!.totalWipConsumed += qty;
          }
        });
      }
    });
  });

  // Compute Balance Qty per item
  let rows = Array.from(groupMap.values()).map(r => {
    r.totalBalanceQty = r.totalIssuedQty - r.totalReturnQty;
    r.contractorBalance = r.totalIssuedQty - r.totalReturnQty - r.totalJmcDone - r.totalWipConsumed;
    if (circle && circle !== 'all') {
      const cStr = circle.toString();
      r.circle = cStr.toUpperCase();
      r.package = getCirclePackage(cStr, r.package);
    }
    return r;
  });

  // Filter out items where all quantities are 0 by default (unless hideZero === 'false')
  if (hideZero !== 'false') {
    rows = rows.filter(r => r.totalIssuedQty !== 0 || r.totalReturnQty !== 0 || r.totalBalanceQty !== 0 || r.totalJmcDone !== 0 || r.totalWipConsumed !== 0 || r.contractorBalance !== 0);
  }

  if (circle && circle !== 'all') {
    const expanded = expandCircle(circle as string) || [circle.toString().toLowerCase()];
    rows = rows.filter(r => expanded.some(c => (r.circle || '').toLowerCase().includes(c.toLowerCase())));
  }

  // Filter by selected package if provided
  if (pkg && pkg !== 'all') {
    const pFilter = pkg.toString().toLowerCase();
    rows = rows.filter(r => (r.package || '').toLowerCase().includes(pFilter));
  }

  rows.sort((a, b) => {
    if (a.tempNum !== b.tempNum) return a.tempNum - b.tempNum;
    
    // Attempt numeric sort for loaSerialNo
    const loaA = Number(a.loaSerialNo);
    const loaB = Number(b.loaSerialNo);
    const isLoaANum = !isNaN(loaA) && a.loaSerialNo !== '' && a.loaSerialNo !== '-';
    const isLoaBNum = !isNaN(loaB) && b.loaSerialNo !== '' && b.loaSerialNo !== '-';

    if (isLoaANum && isLoaBNum) {
      if (loaA !== loaB) return loaA - loaB;
    } else if (isLoaANum) {
      return -1; // Numbers come before strings
    } else if (isLoaBNum) {
      return 1;
    } else {
      const cmp = String(a.loaSerialNo).localeCompare(String(b.loaSerialNo));
      if (cmp !== 0) return cmp;
    }
    
    return a.itemName.localeCompare(b.itemName);
  });

  const totals = rows.reduce((acc, curr) => {
    acc.totalIssuedQty += curr.totalIssuedQty;
    acc.totalReturnQty += curr.totalReturnQty;
    acc.totalBalanceQty += curr.totalBalanceQty;
    acc.contractorBalance += curr.contractorBalance;
    return acc;
  }, {
    totalIssuedQty: 0,
    totalReturnQty: 0,
    totalBalanceQty: 0,
    contractorBalance: 0
  });

  const totalItemsCount = rows.length;
  const totalPages = Math.ceil(totalItemsCount / limitNum) || 1;
  const paginatedRows = rows.slice((pageNum - 1) * limitNum, pageNum * limitNum).map((r, i) => ({
    srNo: (pageNum - 1) * limitNum + i + 1,
    ...r
  }));

  res.status(200).json(new ApiResponse(200, {
    items: paginatedRows,
    totals,
    contractors: contractorList,
    pagination: {
      currentPage: pageNum,
      totalPages,
      totalItems: totalItemsCount,
      limit: limitNum
    }
  }, 'Store Contractor Summary fetched successfully'));
});


export const getVendorItemisedSummary = asyncHandler(async (req: Request, res: Response) => {
  const { vendorName, circles, pkg, subcircle, search, page = 1, limit = 10 } = req.query;
  
  if (!vendorName) {
    return res.status(400).json(new ApiResponse(400, null, "vendorName is required"));
  }

  const isAllVendors = vendorName === 'All Vendors';
  const normStr = (v?: any) => String(v || '').replace(/\s+/g, '').toLowerCase();
  const circleFilterSet = circles && circles !== 'All Circles'
    ? new Set((circles as string).split(',').map(c => c.trim().toLowerCase()).filter(Boolean))
    : null;
  const normPkgFilter = pkg && pkg !== 'All Packages' ? normStr(pkg) : null;
  const normSubcircleFilter = subcircle && subcircle !== 'All Sub-Circles' ? String(subcircle).trim().toLowerCase() : null;
  const searchStr = search ? String(search).trim().toLowerCase() : '';

  const matchQuery: any = { status: { $ne: 'Cancelled' } };
  if (!isAllVendors) matchQuery.vendorName = vendorName;

  const lineItemMatch: any = {};
  if (circleFilterSet) {
    lineItemMatch['lineItems.circle'] = { $in: (circles as string).split(',').map(c => c.trim()) };
  }
  if (pkg && pkg !== 'All Packages') {
    lineItemMatch['lineItems.package'] = pkg;
  }
  if (subcircle && subcircle !== 'All Sub-Circles') {
    lineItemMatch['lineItems.subcircle'] = subcircle;
  }
  if (search) {
    lineItemMatch['$or'] = [
      { 'lineItems.tempCode': new RegExp(`^${search}$`, 'i') },
      { 'lineItems.itemName': new RegExp(search as string, 'i') }
    ];
  }

  const piPipeline: any[] = [
    { $match: matchQuery },
    { $unwind: "$lineItems" }
  ];
  if (Object.keys(lineItemMatch).length > 0) piPipeline.push({ $match: lineItemMatch });
  piPipeline.push({
    $group: {
      _id: {
        tempCode: "$lineItems.tempCode",
        itemName: "$lineItems.itemName"
      },
      description: { $first: "$lineItems.description" },
      totalInvQty: { $sum: "$lineItems.quantity" },
      invoiceNumbers: { $addToSet: "$invoiceNumber" }
    }
  });

  const diQuery: any = { status: { $ne: 'Cancelled' }, isDeleted: { $ne: true } };
  if (!isAllVendors) diQuery.vendorName = vendorName;

  const [piSummaries, masterItems, allDis, allMhrovs, allClientBills, allContractorInvoices] = await Promise.all([
    PurchaseInvoice.aggregate(piPipeline),
    Item.find({ isDeleted: false }).lean(),
    DI.find(diQuery, { _id: 1, circle: 1, package: 1, lineItems: 1 }).lean(),
    Mhrov.find({ status: { $ne: 'Cancelled' } }, { circle: 1, package: 1, items: 1 }).lean(),
    ClientBill.find({ billType: 'Supply', status: { $nin: ['Rejected', 'Cancelled'] as any[] } }, { circle: 1, package: 1, stage: 1, items: 1 }).lean(),
    ContractorInvoice.find({ status: { $nin: ['Rejected', 'Cancelled'] as any[] } }, { circle: 1, package: 1, stage: 1, legacyMetadata: 1, billingCategory: 1, lineItems: 1, items: 1 }).lean()
  ]);

  const masterMap = new Map<string, any[]>();
  const itemIdToMeta = new Map<string, { tempCode: string; loaSerialNo: string; itemName: string; description: string; circle: string; package: string }>();

  masterItems.forEach((mi: any) => {
    const d = mi.dynamicData || {};
    const tempCode = String(d.tempCode || '').trim();
    const loaSerialNo = String(d.loaSerialNo || d.sku || d.loaSrNo || '').trim();
    const itemName = String(d.name || d.itemName || '').trim();
    const description = String(d.description || d.name || '').trim();
    const circle = String(d.circle || '').trim();
    const pkgVal = String(d.package || '').trim();

    itemIdToMeta.set(mi._id.toString(), { tempCode, loaSerialNo, itemName, description, circle, package: pkgVal });
    if (tempCode) {
      if (!masterMap.has(tempCode)) masterMap.set(tempCode, []);
      masterMap.get(tempCode)!.push(d);
    }
  });

  const matchesActiveFilters = (circ?: string, pkgVal?: string, subcirc?: string, tc?: string, name?: string) => {
    if (circleFilterSet) {
      const cLower = String(circ || '').trim().toLowerCase();
      if (!cLower || !circleFilterSet.has(cLower)) return false;
    }
    if (normPkgFilter) {
      const pNorm = normStr(pkgVal);
      if (!pNorm || pNorm !== normPkgFilter) return false;
    }
    if (normSubcircleFilter) {
      const sLower = String(subcirc || '').trim().toLowerCase();
      if (!sLower || sLower !== normSubcircleFilter) return false;
    }
    if (searchStr) {
      const tcMatch = String(tc || '').trim().toLowerCase() === searchStr;
      const nameMatch = String(name || '').toLowerCase().includes(searchStr);
      if (!tcMatch && !nameMatch) return false;
    }
    return true;
  };

  // Vendor-specific invoice numbers and DI IDs for MRHOV attribution
  const vendorInvoiceSet = new Set<string>();
  piSummaries.forEach((pi: any) => {
    (pi.invoiceNumbers || []).forEach((invNo: any) => {
      if (invNo) vendorInvoiceSet.add(String(invNo).trim().toLowerCase());
    });
  });
  const vendorDiIdSet = new Set<string>(allDis.map((d: any) => d._id.toString()));

  // Key by tempCode
  const makeBucketKey = (tc: string) => `${tc}`;

  // 1. Aggregate DI Qty
  const diQtyMap = new Map<string, { qty: number; itemName: string; description: string; tempCode: string }>();
  allDis.forEach((di: any) => {
    (di.lineItems || []).forEach((li: any) => {
      const meta = li.itemId ? itemIdToMeta.get(li.itemId.toString()) : undefined;
      const tc = String(li.tempCode || meta?.tempCode || '').trim();
      const name = String(li.itemName || meta?.itemName || '').trim();
      const desc = String(li.description || meta?.description || name).trim();
      const circ = li.circle || di.circle || meta?.circle || '';
      const pkgVal = li.package || di.package || meta?.package || '';
      const subcirc = li.subcircle || '';
      const qty = Number(li.quantity || 0);

      if (!tc || qty <= 0) return;
      if (!matchesActiveFilters(circ, pkgVal, subcirc, tc, name)) return;

      const bKey = makeBucketKey(tc);
      const cur = diQtyMap.get(bKey) || { qty: 0, itemName: name, description: desc, tempCode: tc };
      cur.qty += qty;
      diQtyMap.set(bKey, cur);
    });
  });

  // 2. Aggregate MRHOV Qty
  const mhrovQtyMap = new Map<string, number>();
  allMhrovs.forEach((m: any) => {
    (m.items || []).forEach((it: any) => {
      const qty = Number(it.mhrovDoneQty || 0);
      if (qty <= 0) return;

      if (!isAllVendors) {
        const invMatch = it.invoiceNo && vendorInvoiceSet.has(String(it.invoiceNo).trim().toLowerCase());
        const diMatch = it.diId && vendorDiIdSet.has(it.diId.toString());
        if (!invMatch && !diMatch) return;
      }

      const meta = it.itemId ? itemIdToMeta.get(it.itemId.toString()) : undefined;
      const tc = String(it.tempCode || meta?.tempCode || '').trim();
      const name = meta?.itemName || '';
      const circ = m.circle || meta?.circle || '';
      const pkgVal = m.package || meta?.package || '';

      if (!tc) return;
      if (!matchesActiveFilters(circ, pkgVal, '', tc, name)) return;

      const bKey = makeBucketKey(tc);
      mhrovQtyMap.set(bKey, (mhrovQtyMap.get(bKey) || 0) + qty);
    });
  });

  // 3. Aggregate Client Bill Qty (Supply: 60%, 30%, 10%)
  const clientBillMap = new Map<string, { s60: number; s30: number; s10: number }>();
  allClientBills.forEach((cb: any) => {
    const stageStr = String(cb.stage || '').toLowerCase();
    (cb.items || []).forEach((it: any) => {
      const qty = Number(it.raBillQty || it.sourceDoneQty || 0);
      if (qty <= 0) return;

      const meta = it.itemId ? itemIdToMeta.get(it.itemId.toString()) : undefined;
      const tc = String(it.tempCode || meta?.tempCode || '').trim();
      const name = String(it.itemName || meta?.itemName || '').trim();
      const circ = it.circle || cb.circle || meta?.circle || '';
      const pkgVal = it.package || cb.package || meta?.package || '';

      if (!tc) return;
      if (!matchesActiveFilters(circ, pkgVal, '', tc, name)) return;

      const bKey = makeBucketKey(tc);
      const cur = clientBillMap.get(bKey) || { s60: 0, s30: 0, s10: 0 };
      if (stageStr.includes('30')) cur.s30 += qty;
      else if (stageStr.includes('10')) cur.s10 += qty;
      else cur.s60 += qty;
      clientBillMap.set(bKey, cur);
    });
  });

  // 4. Aggregate Erection Bill Qty (90%, 10%) & Contractor Bill Qty
  const erectionBillMap = new Map<string, { e90: number; e10: number }>();
  const contractorBillQtyMap = new Map<string, number>();
  allContractorInvoices.forEach((ci: any) => {
    const isErection = String(ci.billingCategory || '').toLowerCase().includes('erection');
    const stageStr = String(ci.stage || '').toLowerCase();
    const docCirc = ci.legacyMetadata?.circle || ci.circle || '';
    const docPkg = ci.legacyMetadata?.package || ci.package || '';
    const lines = ci.lineItems || ci.items || [];

    lines.forEach((li: any) => {
      const qty = Number(li.erectedQty || li.jmcDoneQty || li.quantity || li.raBillQty || 0);
      if (qty <= 0) return;

      const meta = li.itemId ? itemIdToMeta.get(li.itemId.toString()) : undefined;
      const tc = String(li.tempCode || meta?.tempCode || '').trim();
      const name = String(li.description || meta?.itemName || '').trim();
      const circ = li.circle || docCirc || meta?.circle || '';
      const pkgVal = li.package || docPkg || meta?.package || '';

      if (!tc) return;
      if (!matchesActiveFilters(circ, pkgVal, '', tc, name)) return;

      const bKey = makeBucketKey(tc);
      if (isErection) {
        const cur = erectionBillMap.get(bKey) || { e90: 0, e10: 0 };
        if (stageStr.includes('10')) cur.e10 += qty;
        else cur.e90 += qty;
        erectionBillMap.set(bKey, cur);
      } else {
        contractorBillQtyMap.set(bKey, (contractorBillQtyMap.get(bKey) || 0) + qty);
      }
    });
  });

  const computeLoaQty = (tc: string) => {
    let totalLoaQty = 0;
    const masterRows = masterMap.get(tc) || [];
    masterRows.forEach((masterData: any) => {
      if (normPkgFilter) {
        const normMasterPkg = normStr(masterData.package);
        if (normPkgFilter !== normMasterPkg) return;
      }
      if (circleFilterSet) {
        if (circleFilterSet.has('solan')) totalLoaQty += Number(masterData.solanLoaQuantity) || 0;
        if (circleFilterSet.has('nahan')) totalLoaQty += Number(masterData.nahanLoaQuantity) || 0;
        if (circleFilterSet.has('rampur')) totalLoaQty += Number(masterData.rampurLoaQuantity) || 0;
        if (circleFilterSet.has('rohru')) totalLoaQty += Number(masterData.rohruLoaQuantity) || 0;
      } else {
        totalLoaQty += Number(masterData.loaQuantity) || 0;
      }
    });
    return totalLoaQty;
  };

  const itemMap = new Map<string, any>();
  const getKey = (tc: any, itemName: any) => `${tc || ''}-${itemName || ''}`;

  piSummaries.forEach((pi: any) => {
    const tc = String(pi._id.tempCode || '').trim();
    const key = getKey(tc, pi._id.itemName);
    const bKey = makeBucketKey(tc);
    const cb = clientBillMap.get(bKey) || { s60: 0, s30: 0, s10: 0 };
    const eb = erectionBillMap.get(bKey) || { e90: 0, e10: 0 };

    itemMap.set(key, {
      tempCode: tc,
      itemName: pi._id.itemName,
      description: pi.description,
      totalLoaQty: computeLoaQty(tc),
      totalInvQty: pi.totalInvQty || 0,
      totalDiQty: diQtyMap.get(bKey)?.qty || 0,
      totalMhrovQty: mhrovQtyMap.get(bKey) || 0,
      clientBill60Qty: cb.s60,
      clientBill30Qty: cb.s30,
      clientBill10Qty: cb.s10,
      erectionBill90Qty: eb.e90,
      erectionBill10Qty: eb.e10,
      totalContractorBillQty: contractorBillQtyMap.get(bKey) || 0
    });
  });

  // Include DI-only items that do not have PurchaseInvoices yet
  diQtyMap.forEach((diInfo, bKey) => {
    const alreadyExists = Array.from(itemMap.values()).some(
      (r) => makeBucketKey(r.tempCode) === bKey
    );
    if (!alreadyExists) {
      const key = getKey(diInfo.tempCode, diInfo.itemName);
      const cb = clientBillMap.get(bKey) || { s60: 0, s30: 0, s10: 0 };
      const eb = erectionBillMap.get(bKey) || { e90: 0, e10: 0 };

      itemMap.set(key, {
        tempCode: diInfo.tempCode,
        itemName: diInfo.itemName,
        description: diInfo.description,
        totalLoaQty: computeLoaQty(diInfo.tempCode),
        totalInvQty: 0,
        totalDiQty: diInfo.qty,
        totalMhrovQty: mhrovQtyMap.get(bKey) || 0,
        clientBill60Qty: cb.s60,
        clientBill30Qty: cb.s30,
        clientBill10Qty: cb.s10,
        erectionBill90Qty: eb.e90,
        erectionBill10Qty: eb.e10,
        totalContractorBillQty: contractorBillQtyMap.get(bKey) || 0
      });
    }
  });

  const summaries = Array.from(itemMap.values()).sort((a, b) => {
    const tc1 = a.tempCode || '';
    const tc2 = b.tempCode || '';
    const num1 = parseInt(tc1);
    const num2 = parseInt(tc2);
    
    if (!isNaN(num1) && !isNaN(num2)) {
      if (num1 === num2) {
        return tc1.localeCompare(tc2);
      }
      return num1 - num2;
    }
    return tc1.localeCompare(tc2);
  });

  const pageNum = parseInt(page as string, 10);
  const limitNum = parseInt(limit as string, 10);
  
  const paginatedSummaries = summaries.slice((pageNum - 1) * limitNum, pageNum * limitNum);

  res.status(200).json(new ApiResponse(200, {
    items: paginatedSummaries,
    pagination: {
      totalItems: summaries.length,
      currentPage: pageNum,
      totalPages: Math.ceil(summaries.length / limitNum),
      limit: limitNum
    }
  }, 'Vendor itemised summary fetched successfully'));
});

// ===== Contractor Stock Reconciliation =====
import { getContractorStockPosition } from './reconciliation.service';

export const getContractorStockReconciliation = asyncHandler(async (req: Request, res: Response) => {
  const { circle, subcircle, contractorId, tempCode, package: pkg } = req.query;

  const result = await getContractorStockPosition({
    circle: circle as string,
    subcircle: subcircle as string,
    contractorId: contractorId as string,
    tempCode: tempCode as string,
    package: pkg as string
  });

  res.status(200).json(new ApiResponse(200, result, 'Contractor stock reconciliation fetched successfully'));
});
