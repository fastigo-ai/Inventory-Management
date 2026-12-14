import mongoose from 'mongoose';
import { PurchaseOrder } from '../purchases/purchaseOrder.schema';
import { StoreInwardEntry } from '../store/storeInwardEntry.schema';
import { StoreTransfer } from '../store/storeTransfer.schema';
import { ContractorAssignment } from '../contractors/contractorAssignment.schema';
import { ContractorReturn } from '../contractors/contractorReturn.schema';
import { WipRegister } from '../wip/wip.schema';
import { Mhrov } from '../store/mhrov.schema';
import { ContractorInvoice } from '../contractor-billing/contractorInvoice.schema';
import { WipRequiredRegister } from '../wip-required/wipRequired.schema';
import { DI } from '../di/di.schema';
import { PurchaseInvoice } from '../purchases/purchaseInvoice.schema';
import { ContractorWorkOrder } from '../contractors/contractorWorkOrder.schema';
import DemandNote from '../demand-notes/demandNote.schema';
import { ClientBill } from '../client-billing/clientBill.schema';
import { JmcRegister } from '../jmc/jmc.schema';
import { HandoverCertificate } from '../contractor-billing/handoverCertificate.schema';
import { ItemSummary } from '../reports/summary/summary.schema';

const ceoDashboardCache = new Map<string, { timestamp: number; data: any; promise: Promise<any> | null }>();
const CEO_DASHBOARD_CACHE_TTL = 2 * 60 * 1000; // 2 minutes

export const clearCeoDashboardCache = () => {
  ceoDashboardCache.clear();
};

export const buildCeoDashboardSummary = async (filters: any) => {
  const cacheKey = JSON.stringify(filters || {});
  const cached = ceoDashboardCache.get(cacheKey);
  if (cached && (Date.now() - cached.timestamp < CEO_DASHBOARD_CACHE_TTL)) {
    if (cached.promise) return await cached.promise;
    if (cached.data) return cached.data;
  }

  const fetchPromise = (async () => {
    const { package: pkg, circle, subCircle, site, startDate, endDate } = filters || {};

    const getNormalizedVariants = (val: string): string[] => {
      if (!val) return [];
      const t = val.trim();
      return Array.from(new Set([t, t.toUpperCase(), t.toLowerCase(), t.charAt(0).toUpperCase() + t.slice(1).toLowerCase(), `${t} `]));
    };

    // 1. Build Match Queries based on filters
    const baseQuery: any = {};

    const buildFilterArray = (field: any) => {
      if (!field) return null;
      const arr = Array.isArray(field) ? field : [field];
      const validValues = arr.filter(v => v && !v.startsWith('All '));
      if (validValues.length === 0) return null;
      const variants: string[] = [];
      validValues.forEach((val: string) => variants.push(...getNormalizedVariants(val)));
      return Array.from(new Set(variants));
    };

    const pkgFilters = buildFilterArray(pkg);
    if (pkgFilters) baseQuery.package = { $in: pkgFilters };

    const circleFilters = buildFilterArray(circle);
    if (circleFilters) baseQuery.circle = { $in: circleFilters };

    const subCircleFilters = buildFilterArray(subCircle);
    if (subCircleFilters) {
      if (!baseQuery.$and) baseQuery.$and = [];
      baseQuery.$and.push({
        $or: [
          { subcircle: { $in: subCircleFilters } },
          { subCircle: { $in: subCircleFilters } }
        ]
      });
    }

    const siteFilters = buildFilterArray(site);
    if (siteFilters) baseQuery.site = { $in: siteFilters };

    const dateQuery: any = {};
    if (startDate) dateQuery.$gte = new Date(startDate);
    if (endDate) dateQuery.$lte = new Date(endDate);

    if (Object.keys(dateQuery).length > 0) {
      baseQuery.createdAt = dateQuery;
    }

    // 2. Fetch KPI Data (Fully Parallelized via Promise.all)
    const transferInMatch: any = { status: 'RECEIVED' };
    if (circleFilters) transferInMatch.toStore = { $in: circleFilters };
    if (subCircleFilters) transferInMatch.toStore = { $in: subCircleFilters };
    if (dateQuery && Object.keys(dateQuery).length) transferInMatch.createdAt = dateQuery;

    const transferOutMatch: any = { status: { $in: ['IN_TRANSIT', 'RECEIVED'] } };
    if (circleFilters) transferOutMatch.fromStore = { $in: circleFilters };
    if (subCircleFilters) transferOutMatch.fromStore = { $in: subCircleFilters };
    if (dateQuery && Object.keys(dateQuery).length) transferOutMatch.createdAt = dateQuery;

    const transitDetailsMatch: any = { status: 'IN_TRANSIT' };
    if (circleFilters) transitDetailsMatch.fromStore = { $in: circleFilters };
    if (subCircleFilters) transitDetailsMatch.fromStore = { $in: subCircleFilters };
    if (dateQuery && Object.keys(dateQuery).length) transitDetailsMatch.createdAt = dateQuery;

    const piLineItemQuery: any = {};
    if (pkgFilters) piLineItemQuery["lineItems.package"] = { $in: pkgFilters };
    if (circleFilters) piLineItemQuery["lineItems.circle"] = { $in: circleFilters };
    if (subCircleFilters) {
      piLineItemQuery.$and = [{
        $or: [
          { "lineItems.subcircle": { $in: subCircleFilters } },
          { "lineItems.subCircle": { $in: subCircleFilters } }
        ]
      }];
    }
    if (Object.keys(dateQuery).length > 0) piLineItemQuery.createdAt = dateQuery;

    const clientBillMatch: any = { status: { $ne: 'Rejected' } };
    const contractorInvoiceMatch: any = { status: { $nin: ['Rejected', 'Cancelled'] } };

    if (circle && circle !== 'All') {
      const circleClean = circle.trim();
      const circleRegex = new RegExp(`^${circleClean}$`, 'i');
      clientBillMatch.circle = circleRegex;
      contractorInvoiceMatch.$or = [
        { circle: circleRegex },
        { "legacyMetadata.circle": circleRegex }
      ];
    } else if (circleFilters && circleFilters.length > 0) {
      clientBillMatch.circle = { $in: circleFilters };
      contractorInvoiceMatch.$or = [
        { circle: { $in: circleFilters } },
        { "legacyMetadata.circle": { $in: circleFilters } }
      ];
    }

    if (pkg && pkg !== 'All') {
      const pkgNum = pkg.includes('1') ? '1' : pkg.includes('2') ? '2' : '';
      if (pkgNum) {
        const pkgRegex = new RegExp(`Package[\\s-]*${pkgNum}`, 'i');
        clientBillMatch.package = pkgRegex;
        const pkgCond = [
          { package: pkgRegex },
          { "legacyMetadata.package": pkgRegex }
        ];
        if (contractorInvoiceMatch.$or) {
          contractorInvoiceMatch.$and = [
            { $or: contractorInvoiceMatch.$or },
            { $or: pkgCond }
          ];
          delete contractorInvoiceMatch.$or;
        } else {
          contractorInvoiceMatch.$or = pkgCond;
        }
      }
    } else if (pkgFilters && pkgFilters.length > 0) {
      clientBillMatch.package = { $in: pkgFilters };
      const pkgCond = [
        { package: { $in: pkgFilters } },
        { "legacyMetadata.package": { $in: pkgFilters } }
      ];
      if (contractorInvoiceMatch.$or) {
        contractorInvoiceMatch.$and = [
          { $or: contractorInvoiceMatch.$or },
          { $or: pkgCond }
        ];
        delete contractorInvoiceMatch.$or;
      } else {
        contractorInvoiceMatch.$or = pkgCond;
      }
    }

    if (Object.keys(dateQuery).length > 0) {
      clientBillMatch.createdAt = dateQuery;
      contractorInvoiceMatch.createdAt = dateQuery;
    }

    const handoverMatch: any = { status: { $ne: 'Cancelled' } };
    if (circleFilters && circleFilters.length > 0) {
      handoverMatch['locationDetails.circle'] = { $in: circleFilters };
    }
    if (pkgFilters && pkgFilters.length > 0) {
      handoverMatch['locationDetails.package'] = { $in: pkgFilters };
    }
    if (Object.keys(dateQuery).length > 0) {
      handoverMatch.createdAt = dateQuery;
    }

    const summaryMatch: any = {};
    if (pkg && pkg !== 'All') {
      const pkgNum = pkg.includes('1') ? '1' : pkg.includes('2') ? '2' : '';
      if (pkgNum) {
        summaryMatch.package = new RegExp(`Package[\\s-]*${pkgNum}`, 'i');
      }
    } else if (pkgFilters && pkgFilters.length > 0) {
      summaryMatch.package = { $in: pkgFilters };
    }
    if (circle && circle !== 'All') {
      summaryMatch.circle = new RegExp(`^${circle.trim()}$`, 'i');
    } else if (circleFilters && circleFilters.length > 0) {
      summaryMatch.circle = { $in: circleFilters };
    }

    const diPreMatch: any = { ...baseQuery, status: { $ne: 'Cancelled' } };
    if (baseQuery.circle) {
      delete diPreMatch.circle;
      diPreMatch.$or = [{ circle: baseQuery.circle }, { 'lineItems.circle': baseQuery.circle }];
    }

    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const [
      inwardAgg,
      tiAgg,
      toAgg,
      inTransitAgg,
      minAgg,
      mhrovAgg,
      jmcAgg,
      wipAgg,
      wipReqAgg,
      poAgg,
      piAgg,
      contractorBillAgg,
      clientBillAgg,
      woAgg,
      poStatusCounts,
      diStatusCounts,
      piCountAgg,
      piCompletedAgg,
      inwardStatusCounts,
      mhrovStatusCounts,
      woStatusCounts,
      dnStatusCounts,
      minStatusCounts,
      jmcStatusCounts,
      billingStatusCounts,
      handoverStatusCounts,
      circleInwards,
      circleIssued,
      packageInwards,
      packageJmc,
      packagePo,
      packageContractorBilled,
      packageClientBilled,
      packageLoa,
      pendingMhrovs,
      pendingBills,
      diCircleAgg,
      inwardCircleAgg,
      mhrovCircleAgg,
      loaBomCircleAgg,
      jmcCircleAgg,
      returnCircleAgg,
      tiCircleAgg,
      toCircleAgg,
      poCircleAgg,
      piCircleAgg,
      woCircleAgg,
      dnCircleAgg,
      loaValueCircleAgg,
      wipCircleAgg
    ] = await Promise.all([
      StoreInwardEntry.aggregate([
        { $match: baseQuery },
        { $group: { _id: null, totalInwardQty: { $sum: "$totalQty" } } }
      ]),

      StoreTransfer.aggregate([
        { $match: transferInMatch },
        { $unwind: "$items" },
        { $group: { _id: null, qty: { $sum: "$items.receivedQty" } } }
      ]),

      StoreTransfer.aggregate([
        { $match: transferOutMatch },
        { $unwind: "$items" },
        { $group: { _id: null, qty: { $sum: "$items.dispatchedQty" } } }
      ]),

      StoreTransfer.aggregate([
        { $match: transitDetailsMatch },
        { $unwind: '$items' },
        {
          $project: {
            fromStore: 1,
            toStore: 1,
            remainingQty: {
              $max: [
                {
                  $subtract: [
                    { $ifNull: ['$items.dispatchedQty', 0] },
                    { $ifNull: ['$items.receivedQty', 0] }
                  ]
                },
                0
              ]
            }
          }
        },
        { $match: { remainingQty: { $gt: 0 } } },
        { $group: { _id: { from: '$fromStore', to: '$toStore' }, qty: { $sum: '$remainingQty' } } },
        { $sort: { qty: -1 } }
      ]),

      ContractorAssignment.aggregate([
        { $match: baseQuery },
        { $unwind: "$lineItems" },
        { $group: { _id: null, totalIssuedQty: { $sum: "$lineItems.quantity" } } }
      ]),

      Mhrov.aggregate([
        { $match: baseQuery },
        { $unwind: "$items" },
        { $group: { _id: null, totalMhrovQty: { $sum: { $ifNull: ["$items.mhrovDoneQty", 0] } } } }
      ]),

      JmcRegister.aggregate([
        { $match: baseQuery },
        { $unwind: "$items" },
        {
          $group: {
            _id: null,
            totalJmcQty: {
              $sum: {
                $cond: [
                  { $gt: [{ $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } }, 0] },
                  { $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } },
                  { $convert: { input: "$items.claimedQty", to: "double", onError: 0, onNull: 0 } }
                ]
              }
            },
            totalApprovedQty: {
              $sum: { $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } }
            },
            totalSubmittedQty: {
              $sum: { $convert: { input: "$items.claimedQty", to: "double", onError: 0, onNull: 0 } }
            }
          }
        }
      ]),

      WipRegister.aggregate([
        { $match: baseQuery },
        { $unwind: "$items" },
        {
          $group: {
            _id: null,
            totalWipQty: {
              $sum: {
                $cond: [
                  { $gt: [{ $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } }, 0] },
                  { $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } },
                  { $convert: { input: "$items.claimedQty", to: "double", onError: 0, onNull: 0 } }
                ]
              }
            },
            totalApprovedQty: {
              $sum: { $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } }
            },
            totalSubmittedQty: {
              $sum: { $convert: { input: "$items.claimedQty", to: "double", onError: 0, onNull: 0 } }
            }
          }
        }
      ]),

      WipRequiredRegister.aggregate([
        { $match: baseQuery },
        { $unwind: "$items" },
        {
          $group: {
            _id: null,
            totalWipReqQty: {
              $sum: {
                $cond: [
                  { $gt: [{ $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } }, 0] },
                  { $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } },
                  { $convert: { input: "$items.claimedQty", to: "double", onError: 0, onNull: 0 } }
                ]
              }
            },
            totalApprovedQty: {
              $sum: { $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } }
            },
            totalSubmittedQty: {
              $sum: { $convert: { input: "$items.claimedQty", to: "double", onError: 0, onNull: 0 } }
            }
          }
        }
      ]),

      PurchaseOrder.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Cancelled' } } },
        { $group: { _id: null, totalValue: { $sum: "$total" } } }
      ]),

      PurchaseInvoice.aggregate([
        { $match: { status: { $ne: 'Cancelled' } } },
        { $unwind: "$lineItems" },
        { $match: piLineItemQuery },
        {
          $lookup: {
            from: "items",
            localField: "lineItems.itemId",
            foreignField: "_id",
            as: "itemData"
          }
        },
        { $unwind: { path: "$itemData", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            quantity: {
              $convert: { input: "$lineItems.quantity", to: "double", onError: 0, onNull: 0 }
            },
            rate: {
              $convert: {
                input: {
                  $cond: [
                    { $gt: ["$lineItems.rate", 0] },
                    "$lineItems.rate",
                    {
                      $ifNull: [
                        "$itemData.dynamicData.supplyRateWithGst",
                        { $ifNull: ["$itemData.dynamicData.costPrice", 0] }
                      ]
                    }
                  ]
                },
                to: "double",
                onError: 0,
                onNull: 0
              }
            }
          }
        },
        {
          $group: {
            _id: null,
            totalValue: { $sum: { $multiply: ["$quantity", "$rate"] } },
            totalQty: { $sum: "$quantity" }
          }
        }
      ]),

      ContractorInvoice.aggregate([
        { $match: contractorInvoiceMatch },
        {
          $group: {
            _id: {
              circle: { $ifNull: ["$circle", "$legacyMetadata.circle"] },
              package: { $ifNull: ["$package", "$legacyMetadata.package"] },
              billingCategory: "$billingCategory",
              stage: "$stage",
              status: "$status"
            },
            totalValue: { $sum: "$grandTotal" },
            baseValue: { $sum: "$totalBaseAmount" },
            gstValue: { $sum: "$totalGstAmount" },
            totalQty: {
              $sum: {
                $sum: {
                  $map: {
                    input: { $ifNull: ["$lineItems", []] },
                    as: "li",
                    in: { $ifNull: ["$$li.erectedQty", { $ifNull: ["$$li.jmcDoneQty", 0] }] }
                  }
                }
              }
            },
            count: { $sum: 1 }
          }
        }
      ]),

      ClientBill.aggregate([
        { $match: clientBillMatch },
        { $unwind: "$items" },
        {
          $group: {
            _id: {
              circle: "$circle",
              package: "$package",
              stage: "$stage",
              billType: "$billType",
              status: "$status",
              billId: "$_id"
            },
            billTotal: { $sum: { $add: ["$items.totalAmount", { $ifNull: ["$items.gstAmount", 0] }] } },
            billBase: { $sum: "$items.totalAmount" },
            billGst: { $sum: { $ifNull: ["$items.gstAmount", 0] } },
            billQty: { $sum: { $ifNull: ["$items.raBillQty", 0] } }
          }
        },
        {
          $group: {
            _id: {
              circle: "$_id.circle",
              package: "$_id.package",
              stage: "$_id.stage",
              billType: "$_id.billType",
              status: "$_id.status"
            },
            totalValue: { $sum: "$billTotal" },
            baseValue: { $sum: "$billBase" },
            gstValue: { $sum: "$billGst" },
            totalQty: { $sum: "$billQty" },
            count: { $sum: 1 }
          }
        }
      ]),

      ContractorWorkOrder.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Cancelled' } } },
        { $group: { _id: null, totalValue: { $sum: "$totalWoAmount" }, count: { $sum: 1 } } }
      ]),

      // Grouped status counts
      PurchaseOrder.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Cancelled' } } },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      DI.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Cancelled' } } },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      PurchaseInvoice.aggregate([
        { $match: { status: { $ne: 'Cancelled' } } },
        { $unwind: "$lineItems" },
        { $match: piLineItemQuery },
        { $group: { _id: "$_id" } },
        { $count: "count" }
      ]),

      PurchaseInvoice.aggregate([
        { $match: { status: { $in: ['Posted', 'Cleared', 'Paid', 'Approved'] } } },
        { $unwind: "$lineItems" },
        { $match: piLineItemQuery },
        { $group: { _id: "$_id" } },
        { $count: "count" }
      ]),

      StoreInwardEntry.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Voided' } } },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      Mhrov.aggregate([
        { $match: baseQuery },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      ContractorWorkOrder.aggregate([
        { $match: baseQuery },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      DemandNote.aggregate([
        { $match: baseQuery },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      ContractorAssignment.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Cancelled' } } },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      JmcRegister.aggregate([
        { $match: baseQuery },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      ClientBill.aggregate([
        { $match: clientBillMatch },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      HandoverCertificate.aggregate([
        { $match: handoverMatch },
        { $group: { _id: "$status", count: { $sum: 1 } } }
      ]),

      // Circle Performance
      StoreInwardEntry.aggregate([
        { $match: baseQuery },
        { $group: { _id: { circle: "$circle", subCircle: "$subcircle" }, totalQty: { $sum: "$totalQty" } } }
      ]),

      ContractorAssignment.aggregate([
        { $match: baseQuery },
        { $unwind: "$lineItems" },
        { $group: { _id: { circle: "$circle", subCircle: "$subcircle" }, issuedQty: { $sum: "$lineItems.quantity" } } }
      ]),

      // Package Performance
      StoreInwardEntry.aggregate([
        { $match: baseQuery },
        { $group: { _id: "$package", totalQty: { $sum: "$totalQty" } } }
      ]),

      JmcRegister.aggregate([
        { $match: baseQuery },
        { $unwind: "$items" },
        {
          $group: {
            _id: "$package",
            jmcQty: {
              $sum: {
                $cond: [
                  { $gt: [{ $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } }, 0] },
                  { $convert: { input: "$items.approvedQty", to: "double", onError: 0, onNull: 0 } },
                  { $convert: { input: "$items.claimedQty", to: "double", onError: 0, onNull: 0 } }
                ]
              }
            }
          }
        }
      ]),

      PurchaseOrder.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Cancelled' } } },
        { $group: { _id: "$package", totalValue: { $sum: "$total" } } }
      ]),

      ContractorInvoice.aggregate([
        { $match: contractorInvoiceMatch },
        {
          $lookup: {
            from: 'contractorworkorders',
            localField: 'workOrderId',
            foreignField: '_id',
            as: 'wo'
          }
        },
        { $unwind: { path: '$wo', preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: {
              pkg: { $ifNull: ["$package", { $ifNull: ["$legacyMetadata.package", "$wo.package"] }] },
              status: "$status"
            },
            totalValue: { $sum: "$grandTotal" }
          }
        }
      ]),

      ClientBill.aggregate([
        { $match: clientBillMatch },
        { $unwind: "$items" },
        {
          $group: {
            _id: { pkg: "$package", status: "$status" },
            totalValue: { $sum: { $add: ["$items.totalAmount", { $ifNull: ["$items.gstAmount", 0] }] } }
          }
        }
      ]),

      ItemSummary.aggregate([
        { $match: summaryMatch },
        {
          $lookup: {
            from: "items",
            localField: "itemId",
            foreignField: "_id",
            as: "itemData"
          }
        },
        { $unwind: { path: "$itemData", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            package: 1,
            circle: 1,
            loaQty: { $convert: { input: "$loaQty", to: "double", onError: 0, onNull: 0 } },
            invQty: { $convert: { input: "$invQty", to: "double", onError: 0, onNull: 0 } },
            jmcQty: { $convert: { input: "$jmcQty", to: "double", onError: 0, onNull: 0 } },
            supplyRate: {
              $convert: {
                input: {
                  $ifNull: [
                    "$itemData.dynamicData.supplyRateWithGst",
                    { $ifNull: ["$itemData.dynamicData.costPrice", 0] }
                  ]
                },
                to: "double",
                onError: 0,
                onNull: 0
              }
            },
            erectionRate: {
              $convert: {
                input: {
                  $ifNull: [
                    "$itemData.dynamicData.erectionRateWithGst",
                    0
                  ]
                },
                to: "double",
                onError: 0,
                onNull: 0
              }
            }
          }
        },
        {
          $group: {
            _id: "$package",
            totalLoaQty: { $sum: "$loaQty" },
            totalInvQty: { $sum: "$invQty" },
            totalJmcQty: { $sum: "$jmcQty" },
            totalSupplyLoaValue: { $sum: { $multiply: ["$loaQty", "$supplyRate"] } },
            totalErectionLoaValue: { $sum: { $multiply: ["$loaQty", "$erectionRate"] } },
            totalLoaValue: {
              $sum: {
                $multiply: [
                  "$loaQty",
                  { $add: ["$supplyRate", "$erectionRate"] }
                ]
              }
            }
          }
        }
      ]),

      Mhrov.find({ status: { $ne: 'Done' }, createdAt: { $lte: sevenDaysAgo } }).select('circle').lean(),

      ContractorInvoice.find({ status: { $ne: 'Payment Processed' }, grandTotal: { $gt: 1000000 } }).sort({ grandTotal: -1 }).limit(1).lean(),

      DI.aggregate([
        { $match: diPreMatch },
        { $unwind: '$lineItems' },
        {
          $project: {
            effectiveCircle: {
              $cond: [
                { $and: [{ $ne: ['$lineItems.circle', null] }, { $ne: ['$lineItems.circle', ''] }] },
                '$lineItems.circle',
                '$circle'
              ]
            },
            status: '$status',
            diQty: { $ifNull: ['$lineItems.quantity', 0] },
            pendingMhrovQty: { $ifNull: ['$lineItems.pendingMhrovQty', 0] }
          }
        },
        ...(baseQuery.circle ? [{ $match: { effectiveCircle: baseQuery.circle } }] : []),
        {
          $group: {
            _id: { circle: '$effectiveCircle', status: '$status' },
            diQty: { $sum: '$diQty' },
            pendingMhrovQty: { $sum: '$pendingMhrovQty' },
            diIds: { $addToSet: '$_id' }
          }
        },
        {
          $project: {
            _id: 1,
            diQty: 1,
            pendingMhrovQty: 1,
            count: { $size: '$diIds' }
          }
        }
      ]),

      StoreInwardEntry.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Voided' } } },
        {
          $group: {
            _id: { circle: '$circle', subcircle: '$subcircle' },
            inwardQty: { $sum: { $ifNull: ['$totalQty', 0] } },
            invoiceQty: { $sum: { $ifNull: ['$invoiceQty', 0] } },
            rejectedQty: { $sum: { $ifNull: ['$rejectedQty', 0] } },
            srtQty: { $sum: { $ifNull: ['$srt', 0] } },
            count: { $sum: 1 }
          }
        }
      ]),

      Mhrov.aggregate([
        { $match: baseQuery },
        {
          $project: {
            circle: '$circle',
            status: '$status',
            qty: { $sum: '$items.mhrovDoneQty' }
          }
        },
        {
          $group: {
            _id: { circle: '$circle', status: '$status' },
            qty: { $sum: '$qty' },
            count: { $sum: 1 }
          }
        }
      ]),

      ItemSummary.aggregate([
        { $match: summaryMatch },
        {
          $group: {
            _id: '$circle',
            loaQty: { $sum: { $convert: { input: '$loaQty', to: 'double', onError: 0, onNull: 0 } } },
            bomQty: { $sum: { $convert: { input: '$bomQty', to: 'double', onError: 0, onNull: 0 } } }
          }
        }
      ]),

      JmcRegister.aggregate([
        { $match: baseQuery },
        {
          $project: {
            circle: '$circle',
            status: '$status',
            jmcQty: {
              $sum: {
                $map: {
                  input: { $ifNull: ['$items', []] },
                  as: 'it',
                  in: {
                    $cond: [
                      { $gt: [{ $convert: { input: '$$it.approvedQty', to: 'double', onError: 0, onNull: 0 } }, 0] },
                      { $convert: { input: '$$it.approvedQty', to: 'double', onError: 0, onNull: 0 } },
                      { $convert: { input: '$$it.claimedQty', to: 'double', onError: 0, onNull: 0 } }
                    ]
                  }
                }
              }
            }
          }
        },
        {
          $group: {
            _id: '$circle',
            jmcQty: { $sum: '$jmcQty' },
            count: { $sum: 1 }
          }
        }
      ]),

      ContractorReturn.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Cancelled' } } },
        { $unwind: '$lineItems' },
        {
          $group: {
            _id: '$circle',
            returnedQty: {
              $sum: {
                $ifNull: [
                  '$lineItems.returnQty',
                  { $ifNull: ['$lineItems.quantity', { $ifNull: ['$lineItems.acceptedQuantity', 0] }] }
                ]
              }
            },
            count: { $sum: 1 }
          }
        }
      ]),

      StoreTransfer.aggregate([
        { $match: transferInMatch },
        { $unwind: '$items' },
        { $group: { _id: '$toStore', qty: { $sum: { $ifNull: ['$items.receivedQty', 0] } } } }
      ]),

      StoreTransfer.aggregate([
        { $match: transferOutMatch },
        { $unwind: '$items' },
        { $group: { _id: '$fromStore', qty: { $sum: { $ifNull: ['$items.dispatchedQty', 0] } } } }
      ]),

      PurchaseOrder.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Cancelled' } } },
        { $unwind: '$lineItems' },
        {
          $group: {
            _id: { $ifNull: ['$lineItems.circle', '$circle'] },
            poQty: { $sum: { $ifNull: ['$lineItems.quantity', 0] } },
            poValue: { $sum: { $ifNull: ['$lineItems.amount', 0] } }
          }
        }
      ]),

      PurchaseInvoice.aggregate([
        { $match: { status: { $ne: 'Cancelled' } } },
        { $unwind: '$lineItems' },
        { $match: piLineItemQuery },
        {
          $group: {
            _id: '$lineItems.circle',
            piQty: { $sum: { $ifNull: ['$lineItems.quantity', 0] } },
            piValue: { $sum: { $ifNull: ['$lineItems.total', { $ifNull: ['$lineItems.amount', 0] }] } }
          }
        }
      ]),

      ContractorWorkOrder.aggregate([
        { $match: { ...baseQuery, status: { $ne: 'Cancelled' } } },
        {
          $project: {
            circle: '$circle',
            woValue: { $ifNull: ['$totalWoAmount', 0] },
            woQty: { $sum: '$items.woQty' }
          }
        },
        {
          $group: {
            _id: '$circle',
            woQty: { $sum: '$woQty' },
            woValue: { $sum: '$woValue' }
          }
        }
      ]),

      DemandNote.aggregate([
        { $match: { ...baseQuery, status: { $in: ['Approved', 'Fulfilled'] } } },
        {
          $project: {
            circle: '$circle',
            demandQty: { $sum: '$items.demandQty' }
          }
        },
        {
          $group: {
            _id: '$circle',
            demandQty: { $sum: '$demandQty' }
          }
        }
      ]),

      ItemSummary.aggregate([
        { $match: summaryMatch },
        {
          $lookup: {
            from: 'items',
            localField: 'itemId',
            foreignField: '_id',
            as: 'mi'
          }
        },
        { $unwind: { path: '$mi', preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: '$circle',
            loaValue: {
              $sum: {
                $multiply: [
                  { $convert: { input: '$loaQty', to: 'double', onError: 0, onNull: 0 } },
                  { $convert: { input: { $ifNull: ['$mi.dynamicData.supplyRateWithGst', { $ifNull: ['$mi.costPrice', 0] }] }, to: 'double', onError: 0, onNull: 0 } }
                ]
              }
            }
          }
        }
      ]),

      WipRegister.aggregate([
        { $match: baseQuery },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$circle',
            wipQty: {
              $sum: {
                $cond: [
                  { $gt: [{ $ifNull: ['$items.approvedQty', 0] }, 0] },
                  { $ifNull: ['$items.approvedQty', 0] },
                  { $ifNull: ['$items.claimedQty', 0] }
                ]
              }
            }
          }
        }
      ])
    ]);

    const totalInwardQty = inwardAgg[0]?.totalInwardQty || 0;
    const totalTransferInQty = tiAgg[0]?.qty || 0;
    const totalTransferOutQty = toAgg[0]?.qty || 0;

    const transitDetails = inTransitAgg.map(t => ({
      from: t._id.from || 'Unknown',
      to: t._id.to || 'Unknown',
      qty: t.qty
    }));
    const inTransitUnits = transitDetails.reduce((acc, t) => acc + (t.qty || 0), 0);

    const totalIssuedQty = minAgg[0]?.totalIssuedQty || 0;
    const totalMhrovQty = mhrovAgg[0]?.totalMhrovQty || 0;
    const availableStock = totalInwardQty + totalTransferInQty - totalIssuedQty - totalTransferOutQty;

    const totalJmcQty = jmcAgg[0]?.totalJmcQty || 0;
    const totalJmcApprovedQty = jmcAgg[0]?.totalApprovedQty || 0;
    const totalJmcSubmittedQty = jmcAgg[0]?.totalSubmittedQty || 0;
    const totalJmcDone = totalJmcApprovedQty + totalJmcSubmittedQty;

    const totalWipQty = wipAgg[0]?.totalWipQty || 0;
    const totalWipApprovedQty = wipAgg[0]?.totalApprovedQty || 0;
    const totalWipSubmittedQty = wipAgg[0]?.totalSubmittedQty || 0;

    const totalWipReqQty = wipReqAgg[0]?.totalWipReqQty || 0;

    const totalPurchaseValue = poAgg[0]?.totalValue || 0;
    const totalPIValue = piAgg[0]?.totalValue || 0;
    const totalPIQty = piAgg[0]?.totalQty || 0;

    // Contractor & Client Billing (Supply + Erection Reconciliation)
    let contractorBilled = 0;
    let contractorBase = 0;
    let contractorGst = 0;
    let contractorCount = 0;
    let contractorPending = 0;

    let erectionBilled = 0;
    let erectionBase = 0;
    let erectionGst = 0;
    let erectionPending = 0;
    let erectionCount = 0;

    let erection90Billed = 0;
    let erection90Base = 0;
    let erection90Gst = 0;
    let erection90Qty = 0;
    let erection90Count = 0;

    let contractorBillQty = 0;

    let supplyBilled = 0;
    let supplyBase = 0;
    let supplyGst = 0;
    let supplyPending = 0;
    let supplyCount = 0;

    let supply60Billed = 0;
    let supply60Base = 0;
    let supply60Gst = 0;
    let supply60Qty = 0;
    let supply60Count = 0;

    let supply30Billed = 0;
    let supply30Base = 0;
    let supply30Gst = 0;
    let supply30Qty = 0;
    let supply30Count = 0;

    const normalizeCircle = (c: any) => {
      if (!c) return 'Unknown';
      const s = String(c).trim();
      const u = s.toUpperCase();
      if (u === 'ROHRU') return 'Rohru';
      if (u === 'SOLAN' || u === 'KUMARHATTI' || u === 'KUMAR HATI' || u === 'NALAGARH' || u === 'ARKI' || u === 'DHARAMPUR') return 'Solan';
      if (u === 'RAMPUR') return 'Rampur';
      if (u === 'NAHAN') return 'Nahan';
      return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
    };

    const circleBillingMap: Record<string, any> = {};
    const getCircleBilling = (cName: string) => {
      const key = normalizeCircle(cName);
      if (!circleBillingMap[key]) {
        circleBillingMap[key] = {
          circle: key,
          supplyAmount: 0,
          supplyBase: 0,
          supplyGst: 0,
          supplyCount: 0,
          supply60Amount: 0,
          supply60Base: 0,
          supply60Gst: 0,
          supply60Count: 0,
          supply30Amount: 0,
          supply30Base: 0,
          supply30Gst: 0,
          supply30Count: 0,
          erectionAmount: 0,
          erectionBase: 0,
          erectionGst: 0,
          erectionCount: 0,
          erection90Amount: 0,
          erection90Base: 0,
          erection90Gst: 0,
          erection90Count: 0,
          contractorAmount: 0,
          contractorBase: 0,
          contractorGst: 0,
          contractorCount: 0,
          totalAmount: 0,
          totalCount: 0
        };
      }
      return circleBillingMap[key];
    };

    // Process Client Bills (Supply 60% & 30%)
    clientBillAgg.forEach(b => {
      const is30 = b._id.stage === '30%';
      const bQty = Number(b.totalQty || 0);
      if (is30) {
        supply30Billed += b.totalValue;
        supply30Base += b.baseValue;
        supply30Gst += b.gstValue;
        supply30Qty += bQty;
        supply30Count += b.count;
      } else {
        supply60Billed += b.totalValue;
        supply60Base += b.baseValue;
        supply60Gst += b.gstValue;
        supply60Qty += bQty;
        supply60Count += b.count;
      }

      supplyBilled += b.totalValue;
      supplyBase += b.baseValue;
      supplyGst += b.gstValue;
      supplyCount += b.count;
      if (b._id.status !== 'Approved') {
        supplyPending += b.totalValue;
      }

      const bucket = getCircleBilling(b._id.circle);
      if (is30) {
        bucket.supply30Amount += b.totalValue;
        bucket.supply30Base += b.baseValue;
        bucket.supply30Gst += b.gstValue;
        bucket.supply30Qty = (bucket.supply30Qty || 0) + bQty;
        bucket.supply30Count += b.count;
      } else {
        bucket.supply60Amount += b.totalValue;
        bucket.supply60Base += b.baseValue;
        bucket.supply60Gst += b.gstValue;
        bucket.supply60Qty = (bucket.supply60Qty || 0) + bQty;
        bucket.supply60Count += b.count;
      }
      bucket.supplyAmount += b.totalValue;
      bucket.supplyBase += b.baseValue;
      bucket.supplyGst += b.gstValue;
      bucket.supplyCount += b.count;
      bucket.totalAmount += b.totalValue;
      bucket.totalCount += b.count;
    });

    // Process Contractor Invoices (Erection 90% & Contractor Bills)
    contractorBillAgg.forEach(b => {
      const isContractorBill = b._id.billingCategory === 'Contractor Bill';
      const bQty = Number(b.totalQty || 0);
      if (isContractorBill) {
        contractorBilled += b.totalValue;
        contractorBase += b.baseValue;
        contractorGst += b.gstValue;
        contractorBillQty += bQty;
        contractorCount += b.count;
      } else {
        erection90Billed += b.totalValue;
        erection90Base += b.baseValue;
        erection90Gst += b.gstValue;
        erection90Qty += bQty;
        erection90Count += b.count;
      }

      erectionBilled += b.totalValue;
      erectionBase += b.baseValue;
      erectionGst += b.gstValue;
      erectionCount += b.count;
      if (b._id.status !== 'Approved' && b._id.status !== 'Payment Processed') {
        contractorPending += b.totalValue;
        if (!isContractorBill) {
          erectionPending += b.totalValue;
        }
      }

      const bucket = getCircleBilling(b._id.circle);
      if (isContractorBill) {
        bucket.contractorAmount += b.totalValue;
        bucket.contractorBase += b.baseValue;
        bucket.contractorGst += b.gstValue;
        bucket.contractorQty = (bucket.contractorQty || 0) + bQty;
        bucket.contractorCount += b.count;
      } else {
        bucket.erection90Amount += b.totalValue;
        bucket.erection90Base += b.baseValue;
        bucket.erection90Gst += b.gstValue;
        bucket.erection90Qty = (bucket.erection90Qty || 0) + bQty;
        bucket.erection90Count += b.count;
      }
      bucket.erectionAmount += b.totalValue;
      bucket.erectionBase += b.baseValue;
      bucket.erectionGst += b.gstValue;
      bucket.erectionCount += b.count;
      bucket.totalAmount += b.totalValue;
      bucket.totalCount += b.count;
    });

    const billingCircles = Object.values(circleBillingMap).sort((a, b) => b.totalAmount - a.totalAmount);

    // Build DI & MHROV Circle-Wise Reconciliation Ledgers
    const circleDiMap: Record<string, any> = {};
    const getCircleDi = (cName: any) => {
      const key = normalizeCircle(cName);
      if (!circleDiMap[key]) {
        circleDiMap[key] = {
          circle: key,
          loaQty: 0,
          bomQty: 0,
          diQty: 0,
          diCount: 0,
          activeQty: 0,
          activeCount: 0,
          draftQty: 0,
          draftCount: 0,
          inwardQty: 0,
          inwardCount: 0,
          pendingMhrovQty: 0,
          balanceDiLoaQty: 0,
          balanceDiBomQty: 0
        };
      }
      return circleDiMap[key];
    };

    const circleMhrovMap: Record<string, any> = {};
    const getCircleMhrov = (cName: any) => {
      const key = normalizeCircle(cName);
      if (!circleMhrovMap[key]) {
        circleMhrovMap[key] = {
          circle: key,
          diQty: 0,
          diCount: 0,
          inwardQty: 0,
          inwardCount: 0,
          mhrovDoneQty: 0,
          mhrovDoneCount: 0,
          mhrovPendingQty: 0,
          mhrovPendingCount: 0,
          balanceMhrovDiQty: 0,
          balanceMhrovInwardQty: 0
        };
      }
      return circleMhrovMap[key];
    };

    let loaTotalQty = 0;
    let bomTotalQty = 0;
    loaBomCircleAgg.forEach((lb: any) => {
      const lQty = Number(lb.loaQty || 0);
      const bQty = Number(lb.bomQty || 0);
      loaTotalQty += lQty;
      bomTotalQty += bQty;

      const bucket = getCircleDi(lb._id);
      bucket.loaQty += lQty;
      bucket.bomQty += bQty;
    });

    let diTotalQty = 0;
    let diTotalCount = 0;
    let diActiveQty = 0;
    let diActiveCount = 0;
    let diDraftQty = 0;
    let diDraftCount = 0;
    let diPendingMhrovQty = 0;

    diCircleAgg.forEach((d: any) => {
      const qty = Number(d.diQty || 0);
      const cnt = Number(d.count || 0);
      const pend = Number(d.pendingMhrovQty || 0);
      const isDraft = String(d._id?.status || '').toLowerCase() === 'draft';

      diTotalQty += qty;
      diTotalCount += cnt;
      diPendingMhrovQty += pend;
      if (isDraft) {
        diDraftQty += qty;
        diDraftCount += cnt;
      } else {
        diActiveQty += qty;
        diActiveCount += cnt;
      }

      const bucket = getCircleDi(d._id?.circle);
      bucket.diQty += qty;
      bucket.diCount += cnt;
      bucket.pendingMhrovQty += pend;
      if (isDraft) {
        bucket.draftQty += qty;
        bucket.draftCount += cnt;
      } else {
        bucket.activeQty += qty;
        bucket.activeCount += cnt;
      }

      const mhBucket = getCircleMhrov(d._id?.circle);
      mhBucket.diQty += qty;
      mhBucket.diCount += cnt;
    });

    let diInwardQty = 0;
    let diInwardCount = 0;
    inwardCircleAgg.forEach((inv: any) => {
      const qty = Number(inv.inwardQty || 0);
      const cnt = Number(inv.count || 0);
      diInwardQty += qty;
      diInwardCount += cnt;

      const diBucket = getCircleDi(inv._id?.circle);
      diBucket.inwardQty += qty;
      diBucket.inwardCount += cnt;

      const mhBucket = getCircleMhrov(inv._id?.circle);
      mhBucket.inwardQty += qty;
      mhBucket.inwardCount += cnt;
    });

    let mhrovDoneQty = 0;
    let mhrovDoneCount = 0;
    let mhrovPendingQty = 0;
    let mhrovPendingCount = 0;

    mhrovCircleAgg.forEach((m: any) => {
      const qty = Number(m.qty || 0);
      const cnt = Number(m.count || 0);
      const isDone = ['done', 'approved', 'verified', 'completed'].includes(
        String(m._id?.status || '').trim().toLowerCase()
      );
      const bucket = getCircleMhrov(m._id?.circle);

      if (isDone) {
        mhrovDoneQty += qty;
        mhrovDoneCount += cnt;
        bucket.mhrovDoneQty += qty;
        bucket.mhrovDoneCount += cnt;
      } else {
        mhrovPendingQty += qty;
        mhrovPendingCount += cnt;
        bucket.mhrovPendingQty += qty;
        bucket.mhrovPendingCount += cnt;
      }
    });

    const diCircles = Object.values(circleDiMap)
      .map((c: any) => ({
        ...c,
        balanceDiLoaQty: Math.max(0, c.loaQty - c.diQty),
        balanceDiBomQty: Math.max(0, c.bomQty - c.diQty)
      }))
      .sort((a: any, b: any) => b.diQty - a.diQty);
    const diBalanceLoaQty = diCircles.reduce((sum: number, c: any) => sum + c.balanceDiLoaQty, 0);
    const diBalanceBomQty = diCircles.reduce((sum: number, c: any) => sum + c.balanceDiBomQty, 0);

    const mhrovCircles = Object.values(circleMhrovMap)
      .map((c: any) => ({
        ...c,
        balanceMhrovDiQty: Math.max(0, c.diQty - c.mhrovDoneQty),
        balanceMhrovInwardQty: Math.max(0, c.inwardQty - c.mhrovDoneQty)
      }))
      .sort((a: any, b: any) => b.diQty - a.diQty);
    const mhrovBalanceDiQty = mhrovCircles.reduce((sum: number, c: any) => sum + c.balanceMhrovDiQty, 0);
    const mhrovBalanceInwardQty = mhrovCircles.reduce((sum: number, c: any) => sum + c.balanceMhrovInwardQty, 0);

    // Build Supply Bill Balance Circle-Wise Reconciliation Ledger
    const circleSupplyMap: Record<string, any> = {};
    const getCircleSupply = (cName: any) => {
      const key = normalizeCircle(cName);
      if (!circleSupplyMap[key]) {
        circleSupplyMap[key] = {
          circle: key,
          diQty: 0,
          mhrovDoneQty: 0,
          supply60Qty: 0,
          supply60Amount: 0,
          supply60Count: 0,
          supply30Qty: 0,
          supply30Amount: 0,
          supply30Count: 0,
          balanceSupplyMhrovQty: 0,
          balanceSupplyDiQty: 0
        };
      }
      return circleSupplyMap[key];
    };

    Object.values(circleMhrovMap).forEach((m: any) => {
      const bucket = getCircleSupply(m.circle);
      bucket.diQty += Number(m.diQty || 0);
      bucket.mhrovDoneQty += Number(m.mhrovDoneQty || 0);
    });
    billingCircles.forEach((b: any) => {
      const bucket = getCircleSupply(b.circle);
      bucket.supply60Qty += Number(b.supply60Qty || 0);
      bucket.supply60Amount += Number(b.supply60Amount || 0);
      bucket.supply60Count += Number(b.supply60Count || 0);
      bucket.supply30Qty += Number(b.supply30Qty || 0);
      bucket.supply30Amount += Number(b.supply30Amount || 0);
      bucket.supply30Count += Number(b.supply30Count || 0);
    });

    const supplyBalance30Qty = Math.max(0, supply60Qty - supply30Qty);
    const supplyCircles = Object.values(circleSupplyMap)
      .map((c: any) => ({
        ...c,
        balanceSupplyMhrovQty: Math.max(0, c.mhrovDoneQty - c.supply60Qty),
        balanceSupplyDiQty: Math.max(0, c.diQty - c.supply60Qty)
      }))
      .sort((a: any, b: any) => b.mhrovDoneQty - a.mhrovDoneQty);
    const supplyBalanceMhrovQty = supplyCircles.reduce((sum: number, c: any) => sum + c.balanceSupplyMhrovQty, 0);
    const supplyBalanceDiQty = supplyCircles.reduce((sum: number, c: any) => sum + c.balanceSupplyDiQty, 0);

    // Build JMC Balance Circle-Wise Reconciliation Ledger
    const circleJmcMap: Record<string, any> = {};
    const getCircleJmc = (cName: any) => {
      const key = normalizeCircle(cName);
      if (!circleJmcMap[key]) {
        circleJmcMap[key] = {
          circle: key,
          loaQty: 0,
          issuedQty: 0,
          jmcQty: 0,
          jmcCount: 0,
          balanceJmcIssuedQty: 0,
          balanceJmcLoaQty: 0
        };
      }
      return circleJmcMap[key];
    };

    Object.values(circleDiMap).forEach((d: any) => {
      const bucket = getCircleJmc(d.circle);
      bucket.loaQty += Number(d.loaQty || 0);
    });
    circleIssued.forEach((ci: any) => {
      const bucket = getCircleJmc(ci._id?.circle);
      bucket.issuedQty += Number(ci.issuedQty || 0);
    });

    let jmcBreakdownQty = 0;
    let jmcBreakdownCount = 0;
    jmcCircleAgg.forEach((jc: any) => {
      const qty = Number(jc.jmcQty || 0);
      const cnt = Number(jc.count || 0);
      jmcBreakdownQty += qty;
      jmcBreakdownCount += cnt;
      const bucket = getCircleJmc(jc._id);
      bucket.jmcQty += qty;
      bucket.jmcCount += cnt;
    });

    const jmcCircles = Object.values(circleJmcMap)
      .map((c: any) => ({
        ...c,
        balanceJmcIssuedQty: Math.max(0, c.issuedQty - c.jmcQty),
        balanceJmcLoaQty: Math.max(0, c.loaQty - c.jmcQty)
      }))
      .sort((a: any, b: any) => b.issuedQty - a.issuedQty);
    const jmcBalanceIssuedQty = jmcCircles.reduce((sum: number, c: any) => sum + c.balanceJmcIssuedQty, 0);
    const jmcBalanceLoaQty = jmcCircles.reduce((sum: number, c: any) => sum + c.balanceJmcLoaQty, 0);

    // Build Erection Bill & 30%/10% Retention Ledgers
    const circleErectionMap: Record<string, any> = {};
    const getCircleErection = (cName: any) => {
      const key = normalizeCircle(cName);
      if (!circleErectionMap[key]) {
        circleErectionMap[key] = {
          circle: key,
          loaQty: 0,
          jmcQty: 0,
          erection90Qty: 0,
          erection90Count: 0,
          contractorQty: 0,
          contractorCount: 0,
          balanceErectionJmcQty: 0,
          balanceErectionLoaQty: 0
        };
      }
      return circleErectionMap[key];
    };

    const circleRetentionMap: Record<string, any> = {};
    const getCircleRetention = (cName: any) => {
      const key = normalizeCircle(cName);
      if (!circleRetentionMap[key]) {
        circleRetentionMap[key] = {
          circle: key,
          supply60Qty: 0,
          supply60Count: 0,
          supply30Qty: 0,
          supply30Count: 0,
          erection90Qty: 0,
          erection90Count: 0,
          balance30RetentionQty: 0,
          balance10RetentionQty: 0
        };
      }
      return circleRetentionMap[key];
    };

    jmcCircles.forEach((jc: any) => {
      const eBucket = getCircleErection(jc.circle);
      eBucket.loaQty += Number(jc.loaQty || 0);
      eBucket.jmcQty += Number(jc.jmcQty || 0);
    });
    billingCircles.forEach((b: any) => {
      const eBucket = getCircleErection(b.circle);
      eBucket.erection90Qty += Number(b.erection90Qty || 0);
      eBucket.erection90Count += Number(b.erection90Count || 0);
      eBucket.contractorQty += Number(b.contractorQty || 0);
      eBucket.contractorCount += Number(b.contractorCount || 0);

      const rBucket = getCircleRetention(b.circle);
      rBucket.supply60Qty += Number(b.supply60Qty || 0);
      rBucket.supply60Count += Number(b.supply60Count || 0);
      rBucket.supply30Qty += Number(b.supply30Qty || 0);
      rBucket.supply30Count += Number(b.supply30Count || 0);
      rBucket.erection90Qty += Number(b.erection90Qty || 0);
      rBucket.erection90Count += Number(b.erection90Count || 0);
    });

    const erectionCircles = Object.values(circleErectionMap)
      .map((c: any) => ({
        ...c,
        balanceErectionJmcQty: Math.max(0, c.jmcQty - c.erection90Qty),
        balanceErectionLoaQty: Math.max(0, c.loaQty - c.erection90Qty)
      }))
      .sort((a: any, b: any) => b.jmcQty - a.jmcQty);
    const erectionBalanceJmcQty = erectionCircles.reduce((s: number, c: any) => s + c.balanceErectionJmcQty, 0);
    const erectionBalanceLoaQty = erectionCircles.reduce((s: number, c: any) => s + c.balanceErectionLoaQty, 0);

    const retentionCircles = Object.values(circleRetentionMap)
      .map((c: any) => ({
        ...c,
        balance30RetentionQty: Math.max(0, c.supply60Qty - c.supply30Qty),
        balance10RetentionQty: Math.max(0, c.supply60Qty + c.erection90Qty)
      }))
      .sort((a: any, b: any) => b.supply60Qty - a.supply60Qty);
    const retention30BalanceQty = retentionCircles.reduce((s: number, c: any) => s + c.balance30RetentionQty, 0);
    const retention10TotalBalanceQty = retentionCircles.reduce((s: number, c: any) => s + c.balance10RetentionQty, 0);

    // Build Supply/Short & Erection/Saving Ledgers
    const supplyShortCircles = diCircles.map((c: any) => ({
      circle: c.circle,
      loaQty: c.loaQty || 0,
      diQty: c.diQty || 0,
      inwardQty: c.inwardQty || 0,
      balanceShortDiInwardQty: Math.max(0, (c.diQty || 0) - (c.inwardQty || 0)),
      balanceSupplyLoaInwardQty: Math.max(0, (c.loaQty || 0) - (c.inwardQty || 0))
    }));
    const supplyShortDiInwardQty = supplyShortCircles.reduce((s: number, c: any) => s + c.balanceShortDiInwardQty, 0);
    const supplyShortLoaInwardQty = supplyShortCircles.reduce((s: number, c: any) => s + c.balanceSupplyLoaInwardQty, 0);

    const erectionSavingCircles = diCircles.map((d: any) => {
      const jmcC = circleJmcMap[d.circle] || { jmcQty: 0, issuedQty: 0 };
      const erC = circleErectionMap[d.circle] || { erection90Qty: 0 };
      const jQty = Number(jmcC.jmcQty || 0);
      const erectedQty = Number(erC.erection90Qty || 0);
      return {
        circle: d.circle,
        loaQty: d.loaQty || 0,
        bomQty: d.bomQty || 0,
        jmcQty: jQty,
        erectedQty,
        balanceSavingLoaQty: Math.max(0, (d.loaQty || 0) - jQty),
        balanceSavingBomQty: Math.max(0, (d.bomQty || 0) - jQty),
        balanceSavingJmcErectedQty: Math.max(0, jQty - erectedQty)
      };
    });
    const erectionSavingLoaQty = erectionSavingCircles.reduce((s: number, c: any) => s + c.balanceSavingLoaQty, 0);
    const erectionSavingBomQty = erectionSavingCircles.reduce((s: number, c: any) => s + c.balanceSavingBomQty, 0);
    const erectionSavingJmcErectedQty = erectionSavingCircles.reduce((s: number, c: any) => s + c.balanceSavingJmcErectedQty, 0);

    // Build Stock in Books, Physical In Store & Insurance Claim / Missing Ledgers
    // Split Solan into Kumarhatti & Nalagarh sub-stores and ignore non-store vendor/blank transfer names
    const normalizeStoreCircle = (cName: any, subName?: any): string | null => {
      const sub = String(subName || '').trim().toUpperCase();
      const main = String(cName || '').trim().toUpperCase();
      if (sub === 'NALAGARH' || main === 'NALAGARH') return 'Nalagarh';
      if (['KUMARHATTI', 'KUMAR HATI', 'ARKI', 'DHARAMPUR'].includes(sub)) return 'Kumarhatti';
      if (['KUMARHATTI', 'KUMAR HATI', 'ARKI', 'DHARAMPUR', 'SOLAN'].includes(main)) return 'Kumarhatti';
      if (main === 'NAHAN') return 'Nahan';
      if (main === 'RAMPUR') return 'Rampur';
      if (main === 'ROHRU') return 'Rohru';
      return null;
    };

    const circleStockMap: Record<string, any> = {};
    const getCircleStock = (cName: any, subName?: any) => {
      const key = normalizeStoreCircle(cName, subName);
      if (!key) return null;
      if (!circleStockMap[key]) {
        circleStockMap[key] = {
          circle: key,
          inwardQty: 0,
          invoiceQty: 0,
          transferInQty: 0,
          transferOutQty: 0,
          issuedQty: 0,
          returnedQty: 0,
          rejectedQty: 0,
          srtQty: 0,
          balanceStockBooksQty: 0,
          balancePhysicalStoreQty: 0,
          invoiceShortQty: 0,
          inTransitQty: 0,
          balanceInsuranceMissingQty: 0
        };
      }
      return circleStockMap[key];
    };

    inwardCircleAgg.forEach((inv: any) => {
      const b = getCircleStock(inv._id?.circle, inv._id?.subcircle);
      if (!b) return;
      b.inwardQty += Number(inv.inwardQty || 0);
      b.invoiceQty += Number(inv.invoiceQty || 0);
      b.rejectedQty += Number(inv.rejectedQty || 0);
      b.srtQty += Number(inv.srtQty || 0);
    });
    tiCircleAgg.forEach((ti: any) => {
      const b = getCircleStock(ti._id);
      if (!b) return;
      b.transferInQty += Number(ti.qty || 0);
    });
    toCircleAgg.forEach((to: any) => {
      const b = getCircleStock(to._id);
      if (!b) return;
      b.transferOutQty += Number(to.qty || 0);
    });
    circleIssued.forEach((ci: any) => {
      const b = getCircleStock(ci._id?.circle, ci._id?.subCircle);
      if (!b) return;
      b.issuedQty += Number(ci.issuedQty || 0);
    });

    let totalReturnsQty = 0;
    returnCircleAgg.forEach((ret: any) => {
      const rQty = Number(ret.returnedQty || 0);
      totalReturnsQty += rQty;
      const b = getCircleStock(ret._id);
      if (!b) return;
      b.returnedQty += rQty;
    });

    const stockInsuranceCircles = Object.values(circleStockMap)
      .map((c: any) => {
        const books = Math.max(0, c.inwardQty + c.transferInQty - c.issuedQty - c.transferOutQty);
        const physical = Math.max(0, books + c.returnedQty);
        const invShort = Math.max(0, c.invoiceQty - c.inwardQty);
        const inTransit = Math.max(0, c.transferOutQty - c.transferInQty);
        const insMissing = invShort + c.rejectedQty + c.srtQty + inTransit;
        return {
          ...c,
          balanceStockBooksQty: books,
          balancePhysicalStoreQty: physical,
          invoiceShortQty: invShort,
          inTransitQty: inTransit,
          balanceInsuranceMissingQty: insMissing
        };
      })
      .sort((a: any, b: any) => b.inwardQty - a.inwardQty);

    const stockBooksQty = stockInsuranceCircles.reduce((s: number, c: any) => s + c.balanceStockBooksQty, 0);
    const stockPhysicalQty = stockInsuranceCircles.reduce((s: number, c: any) => s + c.balancePhysicalStoreQty, 0);
    const insuranceInvoiceShortQty = stockInsuranceCircles.reduce((s: number, c: any) => s + c.invoiceShortQty, 0);
    const insuranceInTransitQty = stockInsuranceCircles.reduce((s: number, c: any) => s + c.inTransitQty, 0);
    const insuranceRejectedSrtQty = stockInsuranceCircles.reduce((s: number, c: any) => s + c.rejectedQty + c.srtQty, 0);
    const insuranceMissingTotalQty = stockInsuranceCircles.reduce((s: number, c: any) => s + c.balanceInsuranceMissingQty, 0);

    // 4 Extended Balance Groups (Circle-wise + Totals)
    const extCircleMap: Record<string, any> = {};
    const ensureExtCircle = (rawName: string) => {
      const cName = normalizeCircle(rawName);
      if (!cName) return null;
      if (!extCircleMap[cName]) {
        extCircleMap[cName] = {
          circle: cName,
          loaQty: 0, bomQty: 0, loaValue: 0,
          poQty: 0, poValue: 0,
          diQty: 0, piQty: 0, piValue: 0, inwardQty: 0,
          woQty: 0, woValue: 0, demandQty: 0, issuedQty: 0,
          transferOutQty: 0, transferInQty: 0,
          jmcQty: 0, wipQty: 0, returnedQty: 0,
          contractorBilledQty: 0, contractorBilledValue: 0,
          clientSupplyBilledValue: 0, clientErectionBilledValue: 0
        };
      }
      return extCircleMap[cName];
    };

    (loaBomCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.loaQty += Number(r.loaQty || 0); b.bomQty += Number(r.bomQty || 0); }
    });
    (loaValueCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.loaValue += Number(r.loaValue || 0); }
    });
    (poCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.poQty += Number(r.poQty || 0); b.poValue += Number(r.poValue || 0); }
    });
    (diCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.diQty += Number(r.diQty || 0); }
    });
    (piCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.piQty += Number(r.piQty || 0); b.piValue += Number(r.piValue || 0); }
    });
    (inwardCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.inwardQty += Number(r.inwardQty || 0); }
    });
    (woCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.woQty += Number(r.woQty || 0); b.woValue += Number(r.woValue || 0); }
    });
    (dnCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.demandQty += Number(r.demandQty || 0); }
    });
    (circleIssued || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id?.circle || r._id);
      if (b) { b.issuedQty += Number(r.issuedQty || 0); }
    });
    (toCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.transferOutQty += Number(r.qty || 0); }
    });
    (tiCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.transferInQty += Number(r.qty || 0); }
    });
    (jmcCircleAgg || []).forEach((r: any) => {
      const st = (r._id?.status || '').toLowerCase();
      if (st === 'approved' || st === 'submitted') {
        const b = ensureExtCircle(r._id?.circle);
        if (b) { b.jmcQty += Number(r.qty || 0); }
      }
    });
    (wipCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.wipQty += Number(r.wipQty || 0); }
    });
    (returnCircleAgg || []).forEach((r: any) => {
      const b = ensureExtCircle(r._id);
      if (b) { b.returnedQty += Number(r.qty || 0); }
    });
    Object.values(circleBillingMap).forEach((cb: any) => {
      const b = ensureExtCircle(cb.circle);
      if (b) {
        b.contractorBilledQty += Number(cb.contractorQty || 0);
        b.contractorBilledValue += Number(cb.contractorAmount || 0);
        b.clientSupplyBilledValue += Number(cb.supplyAmount || 0);
        b.clientErectionBilledValue += Number(cb.erection90Amount || 0);
      }
    });

    const extendedBalanceCircles = Object.values(extCircleMap)
      .map((c: any) => ({
        ...c,
        balToOrderLoaQty: Math.max(0, c.loaQty - c.poQty),
        balToOrderBomQty: Math.max(0, c.bomQty - c.poQty),
        balPoToDiQty: Math.max(0, c.poQty - c.diQty),
        balPoToPiQty: Math.max(0, c.poQty - c.piQty),
        balPoToPiValue: Math.max(0, c.poValue - c.piValue),
        balPiToInwardQty: Math.max(0, c.piQty - c.inwardQty),
        balScopeToAwardQty: Math.max(0, c.loaQty - c.woQty),
        balWoToDemandQty: Math.max(0, c.woQty - c.demandQty),
        pendingStoreIssueQty: Math.max(0, c.demandQty - c.issuedQty),
        inTransitTransferQty: Math.max(0, c.transferOutQty - c.transferInQty),
        jmcBalanceContractorQty: Math.max(0, c.jmcQty - c.contractorBilledQty),
        contractorStockBalanceQty: Math.max(0, c.issuedQty - c.jmcQty - c.wipQty - c.returnedQty),
        clientTotalBilledValue: c.clientSupplyBilledValue + c.clientErectionBilledValue,
        balLoaToClientValue: Math.max(0, c.loaValue - (c.clientSupplyBilledValue + c.clientErectionBilledValue))
      }))
      .sort((a: any, b: any) => b.loaQty - a.loaQty);

    const poTotalQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.poQty, 0);
    const woTotalQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.woQty, 0);
    const demandedTotalQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.demandQty, 0);
    const totalLoaValue = extendedBalanceCircles.reduce((s: number, c: any) => s + c.loaValue, 0);
    const balToOrderLoaQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.balToOrderLoaQty, 0);
    const balToOrderBomQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.balToOrderBomQty, 0);
    const balPoToDiQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.balPoToDiQty, 0);
    const balPoToPiQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.balPoToPiQty, 0);
    const balPoToPiValue = extendedBalanceCircles.reduce((s: number, c: any) => s + c.balPoToPiValue, 0);
    const balPiToInwardQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.balPiToInwardQty, 0);
    const balScopeToAwardQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.balScopeToAwardQty, 0);
    const balWoToDemandQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.balWoToDemandQty, 0);
    const pendingStoreIssueQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.pendingStoreIssueQty, 0);
    const inTransitTransferQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.inTransitTransferQty, 0);
    const contractorStockBalanceQty = extendedBalanceCircles.reduce((s: number, c: any) => s + c.contractorStockBalanceQty, 0);
    const contractorApprovedValue = Math.max(0, contractorBilled - contractorPending);
    const totalClientBilledValue = supplyBilled + erection90Billed;
    const totalClientPendingValue = supplyPending + erectionPending;
    const totalClientApprovedValue = Math.max(0, totalClientBilledValue - totalClientPendingValue);
    const balLoaToClientValue = Math.max(0, totalLoaValue - totalClientBilledValue);

    const totalWoValue = woAgg[0]?.totalValue || 0;
    const woCount = woAgg[0]?.count || 0;

    // Map status counts helper
    const buildCountMap = (list: any[]) => {
      const map = new Map<string, number>();
      let total = 0;
      list.forEach(item => {
        map.set(item._id, item.count);
        total += item.count;
      });
      return { map, total };
    };

    const poCounts = buildCountMap(poStatusCounts);
    const poTotal = poCounts.total;
    const poCompleted = poCounts.map.get('Sent') || 0;
    const poPending = poCounts.map.get('Pending') || 0;
    const poCleared = poCounts.map.get('Cleared') || 0;

    const diCounts = buildCountMap(diStatusCounts);
    const diTotal = diCounts.total;
    const diCompleted = diCounts.map.get('Active') || 0;

    const piTotal = piCountAgg[0]?.count || 0;
    const piCompleted = piCompletedAgg[0]?.count || 0;

    const inwardCounts = buildCountMap(inwardStatusCounts);
    const inwardTotal = inwardCounts.total;
    const inwardCompleted = (inwardCounts.map.get('Approved') || 0) + (inwardCounts.map.get('Verified') || 0);

    const mhrovCounts = buildCountMap(mhrovStatusCounts);
    const mhrovTotal = mhrovCounts.total;
    let mhrovCompleted = 0;
    mhrovCounts.map.forEach((count, status) => {
      if (['done', 'approved', 'verified', 'completed'].includes((status || '').toLowerCase())) {
        mhrovCompleted += count;
      }
    });

    const woCounts = buildCountMap(woStatusCounts);
    const woTotal = woCounts.total;
    const woCompleted = (woCounts.map.get('Approved') || 0) + (woCounts.map.get('Completed') || 0);

    const dnCounts = buildCountMap(dnStatusCounts);
    const dnTotal = dnCounts.total;
    const dnCompleted = (dnCounts.map.get('Approved') || 0) + (dnCounts.map.get('Fulfilled') || 0);

    const minCounts = buildCountMap(minStatusCounts);
    const minTotal = minCounts.total;
    const minCompleted = minCounts.map.get('Sent') || 0;

    const jmcCounts = buildCountMap(jmcStatusCounts);
    const jmcTotal = jmcCounts.total;
    const jmcCompleted = jmcCounts.map.get('Approved') || 0;

    const billingCounts = buildCountMap(billingStatusCounts);
    const billingTotal = billingCounts.total;
    let billingCompleted = 0;
    billingCounts.map.forEach((count, status) => {
      if (['approved', 'payment processed', 'cleared', 'billed'].includes((status || '').toLowerCase())) {
        billingCompleted += count;
      }
    });

    const handoverCounts = buildCountMap(handoverStatusCounts);
    const handoverTotal = handoverCounts.total;
    let handoverCompleted = 0;
    handoverCounts.map.forEach((count, status) => {
      if (['issued', 'approved', 'completed'].includes((status || '').toLowerCase())) {
        handoverCompleted += count;
      }
    });

    // Circle-wise Performance
    const circlesMap: any = {};
    const initCircle = (cName: string) => {
      const originalName = (cName || 'Unknown').trim();
      const displayCircleName = originalName === 'Unknown' ? 'Unknown' :
        originalName.charAt(0).toUpperCase() + originalName.slice(1).toLowerCase();
      const key = displayCircleName.toUpperCase();

      if (!circlesMap[key]) {
        circlesMap[key] = { circle: displayCircleName, totalQty: 0, issuedQty: 0, progress: 0, subCircles: {} };
      }
      return key;
    };

    circleInwards.forEach(c => {
      let rawCircle = c._id.circle;
      let rawSub = c._id.subCircle;

      const cUpper = (rawCircle || '').trim().toUpperCase();
      if (cUpper === 'KUMARHATTI' || cUpper === 'NALAGARH') {
        rawCircle = 'Solan';
        if (!rawSub) rawSub = cUpper === 'KUMARHATTI' ? 'Kumarhatti' : 'Nalagarh';
      }

      const circleKey = initCircle(rawCircle);
      if (rawSub) {
        const subKey = rawSub.trim().toUpperCase();
        const displaySubName = rawSub.trim().charAt(0).toUpperCase() + rawSub.trim().slice(1).toLowerCase();
        if (!circlesMap[circleKey].subCircles[subKey]) circlesMap[circleKey].subCircles[subKey] = { name: displaySubName, totalQty: 0, issuedQty: 0, progress: 0 };
        circlesMap[circleKey].subCircles[subKey].totalQty += c.totalQty;
      }
      circlesMap[circleKey].totalQty += c.totalQty;
    });

    circleIssued.forEach(c => {
      let rawCircle = c._id.circle;
      let rawSub = c._id.subCircle;

      const cUpper = (rawCircle || '').trim().toUpperCase();
      if (cUpper === 'KUMARHATTI' || cUpper === 'NALAGARH') {
        rawCircle = 'Solan';
        if (!rawSub) rawSub = cUpper === 'KUMARHATTI' ? 'Kumarhatti' : 'Nalagarh';
      }

      const circleKey = initCircle(rawCircle);
      if (rawSub) {
        const subKey = rawSub.trim().toUpperCase();
        const displaySubName = rawSub.trim().charAt(0).toUpperCase() + rawSub.trim().slice(1).toLowerCase();
        if (!circlesMap[circleKey].subCircles[subKey]) circlesMap[circleKey].subCircles[subKey] = { name: displaySubName, totalQty: 0, issuedQty: 0, progress: 0 };
        circlesMap[circleKey].subCircles[subKey].issuedQty += c.issuedQty;
      }
      circlesMap[circleKey].issuedQty += c.issuedQty;
    });

    const circleStats = Object.values(circlesMap).map((c: any) => {
      const subStats = Object.values(c.subCircles).map((sc: any) => ({
        ...sc,
        progress: sc.totalQty > 0 ? Math.round((sc.issuedQty / sc.totalQty) * 100) : 0
      }));
      return {
        circle: c.circle,
        totalQty: c.totalQty,
        issuedQty: c.issuedQty,
        progress: c.totalQty > 0 ? Math.round((c.issuedQty / c.totalQty) * 100) : 0,
        subCircles: subStats
      };
    });

    // Package-wise Physical & Financial
    const packagesMap: any = {};
    const initPackage = (pkgName: string) => {
      let raw = (pkgName || '').trim();
      let normPkgName = 'Package 1 (S/N)';

      // Robust normalization matching Package 1 / Package 2 regardless of hyphen, space, case
      if (/package[\s-_]*2/i.test(raw)) {
        normPkgName = 'Package 2 (R/R)';
      } else if (/package[\s-_]*1/i.test(raw)) {
        normPkgName = 'Package 1 (S/N)';
      } else if (raw.toLowerCase().includes('rampur') || raw.toLowerCase().includes('rohru')) {
        normPkgName = 'Package 2 (R/R)';
      } else if (raw.toLowerCase().includes('solan') || raw.toLowerCase().includes('nahan')) {
        normPkgName = 'Package 1 (S/N)';
      } else {
        normPkgName = raw || 'Package 1 (S/N)';
      }

      if (!packagesMap[normPkgName]) {
        let circles: string[] = [];
        if (normPkgName.includes('Package 1')) circles = ['Solan', 'Nahan'];
        if (normPkgName.includes('Package 2')) circles = ['Rampur', 'Rohru'];
        packagesMap[normPkgName] = {
          name: normPkgName,
          circles,
          loaValue: 0,
          supplyLoaValue: 0,
          erectionLoaValue: 0,
          loaQty: 0,
          inwardQty: 0,
          jmcQty: 0,
          billedValue: 0,
          supplyBilledValue: 0,
          erectionBilledValue: 0,
          pendingValue: 0,
          _totalQty: 0,
          _jmcQty: 0,
          _poValue: 0
        };
      }
      return normPkgName;
    };

    // Pre-initialize both packages
    initPackage('Package 1 (S/N)');
    initPackage('Package 2 (R/R)');

    packageInwards.forEach(p => { const name = initPackage(p._id); packagesMap[name]._totalQty += p.totalQty; packagesMap[name].inwardQty += p.totalQty; });
    packageJmc.forEach(p => { const name = initPackage(p._id); packagesMap[name]._jmcQty += p.jmcQty; packagesMap[name].jmcQty += p.jmcQty; });
    packagePo.forEach(p => { const name = initPackage(p._id); packagesMap[name]._poValue += p.totalValue; });

    (packageLoa || []).forEach(p => {
      const name = initPackage(p._id);
      packagesMap[name].loaValue += p.totalLoaValue || 0;
      packagesMap[name].supplyLoaValue += p.totalSupplyLoaValue || 0;
      packagesMap[name].erectionLoaValue += p.totalErectionLoaValue || 0;
      packagesMap[name].loaQty += p.totalLoaQty || 0;
      if (packagesMap[name].inwardQty === 0 && p.totalInvQty) {
        packagesMap[name].inwardQty = p.totalInvQty;
      }
      if (packagesMap[name].jmcQty === 0 && p.totalJmcQty) {
        packagesMap[name].jmcQty = p.totalJmcQty;
      }
    });

    packageContractorBilled.forEach(p => {
      const pName = initPackage(p._id.pkg);
      packagesMap[pName].billedValue += p.totalValue;
      packagesMap[pName].erectionBilledValue += p.totalValue;
    });

    packageClientBilled.forEach(p => {
      const pName = initPackage(p._id.pkg);
      if (p._id.status === 'Approved') {
        packagesMap[pName].billedValue += p.totalValue;
        packagesMap[pName].supplyBilledValue += p.totalValue;
      } else {
        packagesMap[pName].pendingValue += p.totalValue;
      }
    });

    const packageStats = Object.values(packagesMap).map((p: any) => {
      const targetLoa = p.loaValue > 0 ? p.loaValue : (p._poValue > 0 ? p._poValue : p.billedValue);
      const finPercent = targetLoa > 0 ? Math.min(100, Math.round((p.billedValue / targetLoa) * 100)) : 0;
      const supplyPercent = p.supplyLoaValue > 0 ? Math.min(100, Math.round((p.supplyBilledValue / p.supplyLoaValue) * 100)) : finPercent;
      const erectionPercent = p.erectionLoaValue > 0 ? Math.min(100, Math.round((p.erectionBilledValue / p.erectionLoaValue) * 100)) : 0;

      const loaQty = p.loaQty || 0;
      const inwardQty = p.inwardQty || p._totalQty || 0;
      const jmcQty = p.jmcQty || p._jmcQty || 0;

      // Material execution: inward / loa target qty
      const materialExecutionPercent = loaQty > 0 ? Math.min(100, Math.round((inwardQty / loaQty) * 100)) : (p._totalQty > 0 ? Math.min(100, Math.round((p._jmcQty / p._totalQty) * 100)) : 0);
      // Physical site installed: jmc / loa target qty
      const siteInstalledPercent = loaQty > 0 ? Math.min(100, Math.round((jmcQty / loaQty) * 100 * 10) / 10) : 0;
      // Site installation vs inward stock
      const jmcVsInwardPercent = inwardQty > 0 ? Math.min(100, Math.round((jmcQty / inwardQty) * 100)) : 0;

      const targetCr = Math.round((targetLoa / 10000000) * 100) / 100;
      const billedCr = Math.round((p.billedValue / 10000000) * 100) / 100;
      const pendingCr = Math.round((p.pendingValue / 10000000) * 100) / 100;
      const backlogCr = Math.max(0, Math.round((targetCr - billedCr) * 100) / 100);

      return {
        name: p.name,
        circles: p.circles,
        loaValue: targetCr,
        billedValue: billedCr,
        pendingValue: pendingCr,
        backlogValue: backlogCr,
        financial: finPercent,
        physical: materialExecutionPercent,
        siteInstalledPercent,
        jmcVsInwardPercent,
        supplyLoaValue: Math.round((p.supplyLoaValue / 10000000) * 100) / 100,
        supplyBilledValue: Math.round((p.supplyBilledValue / 10000000) * 100) / 100,
        supplyPercent,
        erectionLoaValue: Math.round((p.erectionLoaValue / 10000000) * 100) / 100,
        erectionBilledValue: Math.round((p.erectionBilledValue / 10000000) * 100) / 100,
        erectionPercent,
        loaQty,
        inwardQty,
        jmcQty
      };
    });

    const alerts: any[] = [];
    alerts.push({
      icon: 'trending-up',
      title: 'Current Physical Stock Volume',
      subtitle: `Total Inward Qty: ${totalInwardQty.toLocaleString()}`
    });

    if (pendingMhrovs.length > 0) {
      const circles = [...new Set(pendingMhrovs.map(m => (m as any).circle).filter(Boolean))].slice(0, 3).join(', ');
      alerts.push({
        icon: 'clock',
        title: `${pendingMhrovs.length} Pending MHROVs > 7 days`,
        subtitle: `Affected Circles: ${circles}${pendingMhrovs.length > 3 ? '...' : ''}`,
        severity: 'medium'
      });
    }

    if (pendingBills.length > 0) {
      alerts.push({
        icon: 'alert',
        title: `High value contractor bill pending processing`,
        subtitle: `Value: ₹ ${(pendingBills[0].grandTotal / 10000000).toFixed(2)} Cr`,
        severity: 'high'
      });
    }

    const pendingDis = diTotal - diCompleted;
    if (pendingDis > 0) {
      alerts.push({
        icon: 'truck',
        title: `${pendingDis} Dispatch Instructions Pending Approval`,
        subtitle: 'Action required in Purchase Portal'
      });
    }

    const responsePayload = {
      kpis: {
        physicalStock: availableStock,
        totalInwardQty: totalInwardQty,
        totalTransferInQty: totalTransferInQty,
        totalTransferOutQty: totalTransferOutQty,
        inTransitQty: inTransitUnits,
        transitDetails: transitDetails,
        materialIssued: totalIssuedQty,
        jmcConsumed: totalJmcDone > 0 ? totalJmcDone : totalJmcQty,
        totalJmcDone: totalJmcDone,
        jmcApprovedQty: totalJmcApprovedQty,
        jmcSubmittedQty: totalJmcSubmittedQty,
        wip: totalWipQty,
        wipApprovedQty: totalWipApprovedQty,
        wipSubmittedQty: totalWipSubmittedQty,
        totalBillingValue: (supplyBilled + erectionBilled) / 10000000,
        totalBillingValueRaw: supplyBilled + erectionBilled,
        pendingBilling: (supplyPending + contractorPending) / 10000000,
        supplyBilled: supplyBilled / 10000000,
        supplyBilledRaw: supplyBilled,
        supplyBaseAmount: supplyBase,
        supplyGstAmount: supplyGst,
        supplyCount,
        supply60Billed: supply60Billed / 10000000,
        supply60BilledRaw: supply60Billed,
        supply60BaseAmount: supply60Base,
        supply60GstAmount: supply60Gst,
        supply60Count,
        supply30Billed: supply30Billed / 10000000,
        supply30BilledRaw: supply30Billed,
        supply30BaseAmount: supply30Base,
        supply30GstAmount: supply30Gst,
        supply30Count,
        erectionBilled: erectionBilled / 10000000,
        erectionBilledRaw: erectionBilled,
        erectionBaseAmount: erectionBase,
        erectionGstAmount: erectionGst,
        erectionCount,
        erection90Billed: erection90Billed / 10000000,
        erection90BilledRaw: erection90Billed,
        erection90BaseAmount: erection90Base,
        erection90GstAmount: erection90Gst,
        erection90Count,
        contractorBilled: contractorBilled / 10000000,
        contractorBilledRaw: contractorBilled,
        contractorBaseAmount: contractorBase,
        contractorGstAmount: contractorGst,
        contractorCount,
        retentionBilled: 0,
        retentionBilledRaw: 0,
        retentionCount: 0,
        totalBillingCount: supplyCount + erectionCount,
        billingCircles,
        loaTotalQty,
        bomTotalQty,
        diTotalQty,
        diTotalCount,
        diActiveQty,
        diActiveCount,
        diDraftQty,
        diDraftCount,
        diInwardQty,
        diInwardCount,
        diBalanceLoaQty,
        diBalanceBomQty,
        diPendingMhrovQty,
        diCircles,
        mhrovInwardQty: diInwardQty,
        mhrovInwardCount: diInwardCount,
        mhrovDoneQty,
        mhrovDoneCount,
        mhrovPendingQty,
        mhrovPendingCount,
        mhrovBalanceDiQty,
        mhrovBalanceInwardQty,
        mhrovCircles,
        supply60Qty,
        supply30Qty,
        supplyBalanceMhrovQty,
        supplyBalanceDiQty,
        supplyBalance30Qty,
        supplyCircles,
        jmcBreakdownQty,
        jmcBreakdownCount,
        jmcBalanceIssuedQty,
        jmcBalanceLoaQty,
        jmcCircles,
        erection90Qty,
        contractorBillQty,
        erectionBalanceJmcQty,
        erectionBalanceLoaQty,
        erectionCircles,
        retention30BalanceQty,
        retention10TotalBalanceQty,
        retentionCircles,
        supplyShortDiInwardQty,
        supplyShortLoaInwardQty,
        supplyShortCircles,
        erectionSavingLoaQty,
        erectionSavingBomQty,
        erectionSavingJmcErectedQty,
        erectionSavingCircles,
        totalReturnsQty,
        stockBooksQty,
        stockPhysicalQty,
        insuranceInvoiceShortQty,
        insuranceInTransitQty,
        insuranceRejectedSrtQty,
        insuranceMissingTotalQty,
        stockInsuranceCircles,
        piValue: totalPIValue,
        piCount: piTotal,
        piQty: totalPIQty,
        woCount,
        totalWoValue: totalWoValue / 10000000,
        totalWoValueRaw: totalWoValue,
        poTotalQty,
        woTotalQty,
        demandedTotalQty,
        totalLoaValue,
        balToOrderLoaQty,
        balToOrderBomQty,
        balPoToDiQty,
        balPoToPiQty,
        balPoToPiValue,
        balPiToInwardQty,
        balScopeToAwardQty,
        balWoToDemandQty,
        pendingStoreIssueQty,
        inTransitTransferQty,
        contractorStockBalanceQty,
        contractorApprovedValue,
        totalClientBilledValue,
        totalClientPendingValue,
        totalClientApprovedValue,
        balLoaToClientValue,
        extendedBalanceCircles,
        poPending,
        poCleared
      },
      charts: {
        physicalStockProgress: [
          { name: 'Received', total: totalInwardQty * 1.2, completed: totalInwardQty, balance: Math.max(0, (totalInwardQty * 1.2) - totalInwardQty) },
          { name: 'Inward', total: totalInwardQty, completed: totalInwardQty, balance: 0 },
          { name: 'MHROV', total: totalInwardQty, completed: totalMhrovQty, balance: Math.max(0, totalInwardQty - totalMhrovQty) },
          { name: 'Available', total: totalInwardQty, completed: Math.max(0, totalInwardQty - totalIssuedQty), balance: totalIssuedQty },
          { name: 'Issued', total: totalInwardQty, completed: totalIssuedQty, balance: Math.max(0, totalInwardQty - totalIssuedQty) },
          { name: 'JMC', total: totalIssuedQty, completed: totalJmcDone > 0 ? totalJmcDone : totalJmcQty, balance: Math.max(0, totalIssuedQty - (totalJmcDone > 0 ? totalJmcDone : totalJmcQty)) },
          { name: 'WIP Consumed', total: totalIssuedQty, completed: totalWipQty, balance: Math.max(0, totalIssuedQty - totalWipQty) },
          { name: 'WIP Required', total: totalIssuedQty, completed: totalWipReqQty, balance: Math.max(0, totalIssuedQty - totalWipReqQty) },
        ].map(i => ({ ...i, total: Math.round(i.total), completed: Math.round(i.completed), balance: Math.round(i.balance) })),
        financialProgress: [
          { name: 'Invoice Value (Procurement)', billed: Math.round((totalPIValue / 10000000) * 100) / 100, pending: 0, count: piTotal, type: 'inward' },
          { name: 'Supply Billed (60%)', billed: Math.round((supply60Billed / 10000000) * 100) / 100, pending: Math.round((supplyPending / 10000000) * 100) / 100, count: supply60Count, type: 'milestone' },
          { name: 'Supply Billed (30%)', billed: Math.round((supply30Billed / 10000000) * 100) / 100, pending: 0, count: supply30Count, type: 'milestone' },
          { name: 'Erection Billed (90%)', billed: Math.round((erection90Billed / 10000000) * 100) / 100, pending: Math.round((contractorPending / 10000000) * 100) / 100, count: erection90Count, type: 'milestone' },
          { name: 'Contractor Bills', billed: Math.round((contractorBilled / 10000000) * 100) / 100, pending: 0, count: contractorCount, type: 'milestone' },
          { name: 'Retention (10%)', billed: 0, pending: 0, count: 0, type: 'retention' }
        ]
      },
      packages: packageStats,
      circles: circleStats,
      alerts: alerts,
      workflow: {
        po: { completed: poCompleted, total: poTotal },
        di: { completed: diCompleted, total: diTotal },
        pi: { completed: piCompleted, total: piTotal },
        inward: { completed: inwardCompleted, total: inwardTotal },
        mhrov: { completed: mhrovCompleted, total: mhrovTotal },
        wo: { completed: woCompleted, total: woTotal },
        dn: { completed: dnCompleted, total: dnTotal },
        min: { completed: minCompleted, total: minTotal },
        jmc: { completed: jmcCompleted, total: jmcTotal },
        billing: { completed: billingCompleted, total: billingTotal },
        handover: { completed: handoverCompleted, total: handoverTotal }
      }
    };

    ceoDashboardCache.set(cacheKey, { timestamp: Date.now(), data: responsePayload, promise: null });
    return responsePayload;
  })();

  ceoDashboardCache.set(cacheKey, { timestamp: Date.now(), data: null, promise: fetchPromise });
  try {
    return await fetchPromise;
  } catch (err) {
    ceoDashboardCache.delete(cacheKey);
    throw err;
  }
};
