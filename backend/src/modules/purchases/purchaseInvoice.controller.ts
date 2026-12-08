import { Request, Response } from 'express';
import { PurchaseInvoice } from './purchaseInvoice.schema';
import { PurchaseOrder } from './purchaseOrder.schema';
import { stringify } from 'csv-stringify/sync';
import { parseAndSanitizeCsv } from '../../utils/csv.util';
import { parse } from 'csv-parse/sync';
import { StoreInwardEntry } from '../store/storeInwardEntry.schema';
import mongoose from 'mongoose';
import { SummaryService } from '../reports/summary/summary.service';
import Item from '../items/item.model';
import { ValidationService } from '../../core/document-engine/validation/validation.service';
import { RelationsService } from '../../core/document-engine/relations/relations.service';
import { DI } from '../di/di.schema';
import { reverseInwardStockUpdate } from '../store/inward.controller';
import { validateLineItemsUnit } from '../../utils/itemValidation.util';

export const createPurchaseInvoice = async (req: Request, res: Response): Promise<void> => {
  try {
    const prData = req.body;
    // Map PR fields to PI fields
    if (!prData.invoiceNumber && !prData.purchaseReceiveNumber) {
      const existingInvoices = await PurchaseInvoice.find({ invoiceNumber: { $regex: /^INV-(\d+)$/i } })
        .select('invoiceNumber')
        .lean();
      let maxNumber = 0;
      for (const inv of existingInvoices) {
        const m = inv.invoiceNumber?.match(/^INV-(\d+)$/i);
        if (m) {
          const num = parseInt(m[1], 10);
          if (num > maxNumber) maxNumber = num;
        }
      }
      prData.invoiceNumber = `INV-${String(maxNumber + 1).padStart(5, '0')}`;
    } else {
      prData.invoiceNumber = prData.invoiceNumber || prData.purchaseReceiveNumber;
    }
    prData.date = prData.date || prData.receiveDate || new Date();
    
    // Always set invoice status to Cleared
    prData.status = 'Cleared';
    
    if (prData.billingFrom) {
      prData.billingCompany = { name: prData.billingFrom };
    } else if (prData.purchaseOrderId) {
      const PurchaseOrder = mongoose.model('PurchaseOrder');
      const po: any = await PurchaseOrder.findOne({ _id: prData.purchaseOrderId, isDeleted: { $ne: true } }).lean();
      if (po && po.billingCompany && po.billingCompany.name) {
        prData.billingCompany = { name: po.billingCompany.name };
      } else if (po && po.billingFrom) {
        prData.billingCompany = { name: po.billingFrom };
      }
    }
    
    if (!prData.diNumber && !prData.diNo && prData.lineItems && prData.lineItems.length > 0) {
      const firstDiId = prData.lineItems.find((i: any) => i.diId)?.diId;
      if (firstDiId) {
        const DIModel = mongoose.model('DI');
        const di: any = await DIModel.findById(firstDiId).lean();
        if (di && di.diNumber) {
          prData.diNumber = di.diNumber;
          prData.diNo = di.diNumber;
        }
      }
    }
    
    if (prData.lineItems) {
      // Validate units against Master Item List
      const validation = await validateLineItemsUnit(prData.lineItems);
      if (!validation.isValid) {
        res.status(400).json({ success: false, message: validation.message });
        return;
      }

      prData.lineItems = prData.lineItems.map((item: any) => {
        const qty = Number(item.totalInvoiceQuantity) || (Number(item.srt || 0) + Number(item.act || 0));
        const rate = Number(item.rate || 0);
        const amount = qty * rate;

        let cgst = Number(item.cgst) || 0;
        let sgst = Number(item.sgst) || 0;
        let igst = Number(item.igst) || 0;

        const gstType = (item.gstType || '').toUpperCase().replace(/\s/g, '');
        if (gstType === 'INTERSTATE') {
          cgst = 0;
          sgst = 0;
          igst = igst > 0 ? igst : 18;
        } else {
          igst = 0; // Default INTRASTATE
          cgst = cgst > 0 ? cgst : 9;
          sgst = sgst > 0 ? sgst : 9;
        }

        const taxAmount = amount * ((cgst + sgst + igst) / 100);
        const totalAmount = amount + taxAmount;

        return {
          ...item,
          quantity: qty,
          totalInventory: qty, // enforce totalInventory === quantity so IR always matches PI
          rate,
          amount,
          cgst,
          sgst,
          igst,
          totalAmount,
          description: item.description || item.itemDescription
        };
      });
      
      const diLinesToConsume = prData.lineItems
        .filter((i: any) => i.diId && i.diLineId)
        .map((i: any) => ({
          lineId: i.diLineId.toString(),
          quantity: Number(i.quantity) || 0,
          itemName: `${i.itemName} (DI: ${prData.diNumber || prData.diNo || 'N/A'}, Temp Code: ${i.tempCode || 'N/A'}, LOA Sr No: ${i.loaSerialNo || 'N/A'}, Circle: ${i.circle || 'N/A'}, Package: ${i.package || 'N/A'})`
        }));
      
      if (diLinesToConsume.length > 0) {
        const diId = prData.lineItems.find((i: any) => i.diId).diId.toString();
        await ValidationService.validateConsumption(diId, diLinesToConsume);
      }
    }

    const newPr = new PurchaseInvoice(prData);
    await newPr.save();

    // Automatically link to DI and PO
    const diId = prData.lineItems?.find((i: any) => i.diId)?.diId;
    if (diId) {
      await RelationsService.linkDocuments(diId.toString(), 'DispatchInstruction', newPr._id.toString(), 'PurchaseInvoice');
      
      // Update DI invoiced quantities and copy missing metadata
      const di = await DI.findById(diId);
      if (di && newPr.lineItems) {
        let diUpdated = false;
        let prNeedsUpdate = false;
        
        newPr.lineItems.forEach((invItem: any) => {
          if (invItem.diLineId) {
            const diItem = di.lineItems.find((dItem: any) => dItem._id.toString() === invItem.diLineId.toString());
            if (diItem) {
              diItem.invoicedQuantity = (diItem.invoicedQuantity || 0) + (Number(invItem.quantity) || 0);
              diUpdated = true;
              
              if (!invItem.circle) { invItem.circle = diItem.circle || di.circle; prNeedsUpdate = true; }
              if (!invItem.package) { invItem.package = diItem.package || di.package; prNeedsUpdate = true; }
              if (!invItem.subcircle) { invItem.subcircle = diItem.subcircle || di.subcircle; prNeedsUpdate = true; }
              if (!invItem.loaSerialNo) { invItem.loaSerialNo = diItem.loaSerialNo; prNeedsUpdate = true; }
            }
          }
        });
        if (diUpdated) {
          await di.save();
        }
        if (prNeedsUpdate) {
          await newPr.save();
        }
      }
    }
    if (newPr.purchaseOrderId) {
      await RelationsService.linkDocuments(newPr.purchaseOrderId.toString(), 'PurchaseOrder', newPr._id.toString(), 'PurchaseInvoice');
      
      // Update PO invoiced quantities
      const po = await PurchaseOrder.findOne({ _id: newPr.purchaseOrderId, isDeleted: { $ne: true } });
      if (po && newPr.lineItems) {
        let poUpdated = false;
        newPr.lineItems.forEach((invItem: any) => {
          const poItem = po.lineItems.find((pItem: any) => 
            (pItem.itemId && invItem.itemId && pItem.itemId.toString() === invItem.itemId.toString()) || 
            (pItem.tempCode && invItem.tempCode && pItem.tempCode === invItem.tempCode) ||
            pItem.itemName === invItem.itemName
          );
          if (poItem) {
            poItem.invoicedQuantity = (poItem.invoicedQuantity || 0) + (Number(invItem.quantity) || 0);
            poUpdated = true;
          }
        });
        if (poUpdated) {
          await po.save();
        }
      }
    }

    if (newPr.lineItems && newPr.lineItems.length > 0) {
      const activeLineItems = newPr.lineItems.filter((item: any) => (Number(item.quantity) || Number(item.totalInventory) || 0) > 0);
      const inwardEntries = activeLineItems.map((item: any) => ({
        purchaseInvoiceId: newPr._id,
        purchaseOrderId: newPr.purchaseOrderId,
        poNumber: newPr.purchaseOrderNumber,
        poDate: item.poDate,
        billingFrom: newPr.billingCompany?.name || (newPr as any).billingFrom,
        vendorName: newPr.vendorName,
        invoiceNumber: newPr.invoiceNumber,
        invoiceDate: newPr.date,
        diRefNo: newPr.diNumber || (newPr as any).diNo,
        diId: item.diId || (newPr as any).diId,
        circle: item.circle,
        subcircle: item.subcircle,
        package: item.package,
        unit: item.unit,
        invoiceQty: item.totalInventory !== undefined ? item.totalInventory : item.quantity,
        totalQty: item.totalInventory !== undefined ? item.totalInventory : item.quantity,
        srt: item.srt,
        act: item.act,
        rate: item.rate,
        amount: item.totalAmount,
        tempCode: item.tempCode,
        itemId: item.itemId,
        itemName: item.itemName,
        itemDescription: item.itemDescription,
        hsnCode: item.hsnCode,
        cgst: item.cgst,
        sgst: item.sgst,
        igst: item.igst,
        taxableAmount: item.amount,
        serialNumber: item.loaSerialNo,
        status: 'Pending Receipt',
        packingList: [{ packType: 'BOX', quantity: item.quantity || 0 }] // default packing
      }));
      if (inwardEntries.length > 0) {
        await StoreInwardEntry.insertMany(inwardEntries);
      }

      // Rebuild summary for all items
      for (const item of newPr.lineItems) {
        if (item.itemId) SummaryService.rebuildForItem(item.itemId.toString()).catch(console.error);
      }
    }

    res.status(201).json({
      success: true,
      data: newPr
    });
  } catch (error: any) {
    console.error('Error creating Purchase Invoice:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create Purchase Invoice',
      error: error.message
    });
  }
};

export const getPurchaseInvoices = async (req: Request, res: Response): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 50;
    const skip = (page - 1) * limit;

    const filter: any = {};
    
    if (req.query.vendorName) {
      filter.vendorName = req.query.vendorName;
    }
    
    if (req.query.invoiceNumber) {
      const q = req.query.invoiceNumber as string;
      if (/^\d+$/.test(q)) {
        filter.invoiceNumber = q; // Exact search for pure numbers
      } else {
        filter.invoiceNumber = { $regex: q, $options: 'i' };
      }
    }

    if (req.query.status) {
      const statuses = Array.isArray(req.query.status) ? req.query.status : [req.query.status];
      filter.status = { $in: statuses };
    }

    if (req.query.receiptStatus) {
      const rStatuses = Array.isArray(req.query.receiptStatus) ? req.query.receiptStatus : [req.query.receiptStatus];
      filter.receiptStatus = { $in: rStatuses };
    }

    if (req.query.billedStatus) {
      const bStatuses = Array.isArray(req.query.billedStatus) ? req.query.billedStatus : [req.query.billedStatus];
      filter.billedStatus = { $in: bStatuses };
    }

    if (req.query.fromDate || req.query.toDate) {
      filter.date = {};
      if (req.query.fromDate) filter.date.$gte = new Date(req.query.fromDate as string);
      if (req.query.toDate) {
        const toDate = new Date(req.query.toDate as string);
        toDate.setHours(23, 59, 59, 999);
        filter.date.$lte = toDate;
      }
    }

    if (req.query.minAmount || req.query.maxAmount) {
      filter.total = {};
      if (req.query.minAmount) filter.total.$gte = Number(req.query.minAmount);
      if (req.query.maxAmount) filter.total.$lte = Number(req.query.maxAmount);
    }

    if (req.query.hasPO === 'true') {
      filter.purchaseOrderId = { $exists: true, $ne: null };
    } else if (req.query.hasPO === 'false') {
      filter.purchaseOrderId = { $eq: null };
    }

    if (req.query.hasDI === 'true') {
      filter.$or = [
        { diNumber: { $exists: true, $ne: '' } },
        { 'lineItems.diId': { $exists: true, $ne: null } }
      ];
    } else if (req.query.hasDI === 'false') {
      filter.$and = [
        { $or: [{ diNumber: { $exists: false } }, { diNumber: '' }] },
        { 'lineItems.diId': { $eq: null } }
      ];
    }

    const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'date';
    const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;
    const sortConfig: Record<string, 1 | -1> = { [sortBy]: sortOrder };
    if (sortBy !== 'createdAt') {
      sortConfig.createdAt = -1;
    }

    const [prs, total] = await Promise.all([
      PurchaseInvoice.find(filter).sort(sortConfig).skip(skip).limit(limit).lean(),
      PurchaseInvoice.countDocuments(filter)
    ]);

    const prsWithQuantity = await Promise.all(prs.map(async (pr: any) => {
      // Map it back for the frontend which expects PR fields
      pr.purchaseReceiveNumber = pr.invoiceNumber;
      pr.PurchaseInvoiceNumber = pr.invoiceNumber;
      pr.receiveDate = pr.date;
      
      const quantity = pr.lineItems?.reduce((acc: number, item: any) => acc + (Number(item.quantity) || Number(item.totalInvoiceQuantity) || 0), 0) || 0;
      
      let storeStatus = 'Pending';
      const totalEntries = await StoreInwardEntry.countDocuments({ purchaseInvoiceId: pr._id });
      if (totalEntries > 0) {
        const pendingEntries = await StoreInwardEntry.countDocuments({
          purchaseInvoiceId: pr._id,
          status: { $in: ['Pending Receipt', 'Draft'] }
        });
        storeStatus = pendingEntries > 0 ? 'Pending' : 'Accepted';
      } else {
        // If there are no entries but status is Draft, then it hasn't reached the store yet
        storeStatus = pr.status === 'Draft' ? 'Draft' : 'Pending';
      }

      return {
        ...pr,
        quantity,
        storeStatus
      };
    }));

    res.status(200).json({
      success: true,
      data: {
        prs: prsWithQuantity,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        }
      }
    });
  } catch (error: any) {
    console.error('Error fetching Purchase Invoices:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch Purchase Invoices',
      error: error.message
    });
  }
};

export const getUniqueVendors = async (req: Request, res: Response): Promise<void> => {
  try {
    const vendors = await PurchaseInvoice.distinct('vendorName');
    res.status(200).json({
      success: true,
      data: vendors.filter(v => v) // filter out null/undefined
    });
  } catch (error: any) {
    console.error('Error fetching unique vendors:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch unique vendors',
      error: error.message
    });
  }
};

export const getPurchaseInvoiceById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const pr: any = await PurchaseInvoice.findById(id)
      .populate('lineItems.itemId', 'dynamicData')
      .lean();

    if (!pr) {
      res.status(404).json({
        success: false,
        message: 'Purchase Invoice not found'
      });
      return;
    }

    // Hydrate missing descriptions and units from the populated itemId, then revert itemId to string
    if (pr.lineItems && pr.lineItems.length > 0) {
      pr.lineItems = pr.lineItems.map((item: any) => {
        if (!item.description && item.itemId && item.itemId.dynamicData) {
          item.description = item.itemId.dynamicData.description || item.itemId.dynamicData.itemDescription || '';
        }
        if (!item.unit && item.itemId && item.itemId.dynamicData) {
          item.unit = item.itemId.dynamicData.unit || item.itemId.dynamicData.uom || '';
        }
        
        // Ensure itemId is a string ID for the frontend forms
        if (item.itemId && item.itemId._id) {
          item.itemId = item.itemId._id.toString();
        }
        
        // Map quantity and inventory fields for frontend components expecting these keys
        item.invoiceQuantity = item.quantity || 0;
        item.totalInvoiceQuantity = item.totalInventory || item.quantity || 0;
        
        return item;
      });
    }

    // Check if any StoreInwardEntry is beyond PENDING_RECEIPT or DRAFT
    const lockedEntries = await StoreInwardEntry.countDocuments({
      purchaseInvoiceId: pr._id,
      status: { $nin: ['Pending Receipt', 'Draft'] }
    });

    // Map fields for frontend
    pr.purchaseReceiveNumber = pr.invoiceNumber;
    pr.PurchaseInvoiceNumber = pr.invoiceNumber;
    pr.receiveDate = pr.date;
    pr.billingFrom = pr.billingCompany?.name || pr.billingFrom || '';

    res.status(200).json({
      success: true,
      data: {
        ...pr,
        isLocked: lockedEntries > 0
      }
    });
  } catch (error: any) {
    console.error('Error fetching Purchase Invoice:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch Purchase Invoice',
      error: error.message
    });
  }
};

export const getNextPurchaseInvoiceNumber = async (req: Request, res: Response): Promise<void> => {
  try {
    const existingInvoices = await PurchaseInvoice.find({ invoiceNumber: { $regex: /^INV-(\d+)$/i } })
      .select('invoiceNumber')
      .lean();
      
    let maxNumber = 0;
    for (const inv of existingInvoices) {
      const match = inv.invoiceNumber?.match(/^INV-(\d+)$/i);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNumber) maxNumber = num;
      }
    }
    const nextNumber = maxNumber + 1;
    
    res.status(200).json({
      success: true,
      data: {
        prefix: 'INV-',
        nextNumber: String(nextNumber).padStart(5, '0'),
        fullNumber: `INV-${String(nextNumber).padStart(5, '0')}`
      }
    });
  } catch (error: any) {
    console.error('Error fetching next PR number:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch next PR number',
      error: error.message
    });
  }
};

export const updatePurchaseInvoice = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const updateData = req.body;
    
    const lockedEntries = await StoreInwardEntry.countDocuments({
      purchaseInvoiceId: id,
      status: { $nin: ['Pending Receipt', 'Draft'] }
    });

    // If they are trying to modify line items or core details on a locked invoice, block it.
    // If they are just updating the status (e.g., to 'Received'), allow it.
    const isStatusOnlyUpdate = Object.keys(updateData).length === 1 && updateData.status;
    const isNotesUpdate = Object.keys(updateData).every(k => ['status', 'notes', 'remarks'].includes(k));
    
    if (lockedEntries > 0 && !isStatusOnlyUpdate && !isNotesUpdate) {
      res.status(400).json({
        success: false,
        message: 'Cannot edit this Purchase Invoice because the Store Manager has already begun processing it.'
      });
      return;
    }

    if (updateData.purchaseReceiveNumber) updateData.invoiceNumber = updateData.purchaseReceiveNumber;
    if (updateData.receiveDate) updateData.date = updateData.receiveDate;
    
    if (updateData.billingFrom) {
      updateData.billingCompany = { name: updateData.billingFrom };
    }
    
    // Always set status to Cleared as requested
    updateData.status = 'Cleared';

    if (updateData.lineItems) {
      // Validate units against Master Item List
      const validation = await validateLineItemsUnit(updateData.lineItems);
      if (!validation.isValid) {
        res.status(400).json({ success: false, message: validation.message });
        return;
      }

      updateData.lineItems = updateData.lineItems.map((item: any) => {
        const qty = Number(item.quantity || item.invoiceQuantity || item.act || 0);
        const rate = Number(item.rate || 0);
        const amount = qty * rate;

        let cgst = Number(item.cgst) || 0;
        let sgst = Number(item.sgst) || 0;
        let igst = Number(item.igst) || 0;

        const gstType = (item.gstType || '').toUpperCase().replace(/\s/g, '');
        if (gstType === 'INTERSTATE') {
          cgst = 0;
          sgst = 0;
          igst = igst > 0 ? igst : 18;
        } else {
          igst = 0; // Default INTRASTATE
          cgst = cgst > 0 ? cgst : 9;
          sgst = sgst > 0 ? sgst : 9;
        }

        const taxAmount = amount * ((cgst + sgst + igst) / 100);
        const totalAmount = amount + taxAmount;

        return {
          ...item,
          quantity: qty,
          totalInventory: qty, // enforce totalInventory === quantity so IR always matches PI
          rate,
          amount,
          cgst,
          sgst,
          igst,
          totalAmount,
          description: item.description || item.itemDescription
        };
      });
      
      const diLinesToConsume = updateData.lineItems
        .filter((i: any) => i.diId && i.diLineId)
        .map((i: any) => ({
          lineId: i.diLineId.toString(),
          quantity: Number(i.quantity) || 0,
          itemName: `${i.itemName} (DI: ${updateData.diNumber || updateData.diNo || 'N/A'}, Temp Code: ${i.tempCode || 'N/A'}, Circle: ${i.circle || 'N/A'}, Package: ${i.package || 'N/A'})`
        }));
      
      if (diLinesToConsume.length > 0) {
        const diId = updateData.lineItems.find((i: any) => i.diId).diId.toString();
        await ValidationService.validateConsumption(diId, diLinesToConsume, typeof id === 'string' ? id : String(id));
      }
    }

    const updatedPr: any = await PurchaseInvoice.findByIdAndUpdate(id, updateData, { returnDocument: 'after' }).lean();
    
    if (!updatedPr) {
      res.status(404).json({
        success: false,
        message: 'Purchase Invoice not found'
      });
      return;
    }

    // Automatically link to DI and PO
    const diId = updateData.lineItems?.find((i: any) => i.diId)?.diId;
    if (diId) {
      await RelationsService.linkDocuments(diId.toString(), 'DispatchInstruction', updatedPr._id.toString(), 'PurchaseInvoice');
    }
    if (updatedPr.purchaseOrderId) {
      await RelationsService.linkDocuments(updatedPr.purchaseOrderId.toString(), 'PurchaseOrder', updatedPr._id.toString(), 'PurchaseInvoice');
    }

    // 2. Synchronize StoreInwardEntry records ONLY if lineItems were modified
    if (updateData.lineItems && updatedPr.lineItems && updatedPr.lineItems.length > 0) {
      // Delete existing pending entries
      await StoreInwardEntry.deleteMany({
        purchaseInvoiceId: updatedPr._id,
        status: { $in: ['Pending Receipt', 'Draft'] }
      });

      // Recreate them with updated items
      const inwardEntries = updatedPr.lineItems.map((item: any) => ({
        purchaseInvoiceId: updatedPr._id,
        purchaseOrderId: updatedPr.purchaseOrderId,
        poNumber: updatedPr.purchaseOrderNumber,
        poDate: item.poDate,
        billingFrom: updatedPr.billingCompany?.name || updatedPr.billingFrom,
        vendorName: updatedPr.vendorName,
        invoiceNumber: updatedPr.invoiceNumber,
        invoiceDate: updatedPr.date,
        diRefNo: updatedPr.diNumber || updatedPr.diNo,
        diId: item.diId || (updatedPr as any).diId,
        circle: item.circle,
        subcircle: item.subcircle,
        package: item.package,
        unit: item.unit,
        invoiceQty: item.totalInventory !== undefined ? item.totalInventory : item.quantity,
        totalQty: item.totalInventory !== undefined ? item.totalInventory : item.quantity,
        rate: item.rate,
        amount: item.amount,
        tempCode: item.tempCode,
        itemId: item.itemId,
        itemName: item.itemName,
        hsnCode: item.hsnCode,
        cgst: item.cgst,
        sgst: item.sgst,
        igst: item.igst,
        taxableAmount: item.amount,
        serialNumber: item.loaSerialNo,
        status: 'Pending Receipt',
        packingList: [{ packType: 'BOX', quantity: item.invoiceQuantity || 0 }]
      }));
      await StoreInwardEntry.insertMany(inwardEntries);
    }

    // Rebuild summary for old and new items
    const oldItemIds = updatedPr?.lineItems?.map((li: any) => li.itemId?.toString()).filter(Boolean) || [];
    const newItemIds = updateData.lineItems?.map((li: any) => li.itemId?.toString()).filter(Boolean) || [];
    const allAffectedItemIds = Array.from(new Set([...oldItemIds, ...newItemIds]));
    
    for (const itemId of allAffectedItemIds) {
      if (itemId) SummaryService.rebuildForItem(itemId).catch(console.error);
    }

    res.status(200).json({
      success: true,
      message: 'Purchase Invoice updated successfully',
      data: updatedPr
    });
  } catch (error: any) {
    console.error('Error updating Purchase Invoice:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update Purchase Invoice',
      error: error.message
    });
  }
};

export const deletePurchaseInvoice = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    
    // 1. Fetch all StoreInwardEntry records linked to this invoice
    const inwardEntries = await StoreInwardEntry.find({ purchaseInvoiceId: id });
    
    // 2. Rollback inventory for any processed inward entries
    for (const entry of inwardEntries) {
      if (entry.status === 'Verified' || entry.status === 'Submitted') {
        await reverseInwardStockUpdate(entry._id.toString());
      }
    }

    const pi = await PurchaseInvoice.findById(id);
    
    if (!pi) {
      res.status(404).json({
        success: false,
        message: 'Purchase Invoice not found'
      });
      return;
    }

    // 3. Delete all inward entries for this invoice
    await StoreInwardEntry.deleteMany({
      purchaseInvoiceId: id
    });
    
    // 4. Delete the Purchase Invoice itself
    await PurchaseInvoice.findByIdAndDelete(id);

    // Rebuild summary for deleted/cancelled items
    if (pi.lineItems && pi.lineItems.length > 0) {
      for (const item of pi.lineItems) {
        if (item.itemId) SummaryService.rebuildForItem(item.itemId.toString()).catch(console.error);
      }
    }

    res.status(200).json({
      success: true,
      message: pi.status === 'Draft' ? 'Purchase Invoice hard deleted successfully' : 'Purchase Invoice cancelled successfully'
    });
  } catch (error: any) {
    console.error('Error deleting Purchase Invoice:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete Purchase Invoice',
      error: error.message
    });
  }
};

export const exportPurchaseInvoices = async (req: Request, res: Response): Promise<void> => {
  try {
    const filter: any = {};
    
    if (req.query.vendorName) {
      filter.vendorName = req.query.vendorName;
    }
    
    if (req.query.invoiceNumber) {
      const q = req.query.invoiceNumber as string;
      if (/^\d+$/.test(q)) {
        filter.invoiceNumber = q;
      } else {
        filter.invoiceNumber = { $regex: q, $options: 'i' };
      }
    }

    if (req.query.status) {
      const statuses = Array.isArray(req.query.status) ? req.query.status : [req.query.status];
      filter.status = { $in: statuses };
    }

    if (req.query.receiptStatus) {
      const rStatuses = Array.isArray(req.query.receiptStatus) ? req.query.receiptStatus : [req.query.receiptStatus];
      filter.receiptStatus = { $in: rStatuses };
    }

    if (req.query.billedStatus) {
      const bStatuses = Array.isArray(req.query.billedStatus) ? req.query.billedStatus : [req.query.billedStatus];
      filter.billedStatus = { $in: bStatuses };
    }

    if (req.query.fromDate || req.query.toDate) {
      filter.date = {};
      if (req.query.fromDate) filter.date.$gte = new Date(req.query.fromDate as string);
      if (req.query.toDate) {
        const toDate = new Date(req.query.toDate as string);
        toDate.setHours(23, 59, 59, 999);
        filter.date.$lte = toDate;
      }
    }

    if (req.query.hasPO) {
      filter.purchaseOrderId = req.query.hasPO === 'true' ? { $exists: true, $ne: null } : { $eq: null };
    }

    if (req.query.hasDI) {
      filter.diNumber = req.query.hasDI === 'true' ? { $exists: true, $ne: '' } : { $in: [null, ''] };
    }

    if (req.query.minAmount || req.query.maxAmount) {
      filter.total = {};
      if (req.query.minAmount) filter.total.$gte = Number(req.query.minAmount);
      if (req.query.maxAmount) filter.total.$lte = Number(req.query.maxAmount);
    }

    const receives = await PurchaseInvoice.find(filter).sort({ createdAt: 1 }).lean();

    const csvData = receives.flatMap(r => 
      r.lineItems && r.lineItems.length > 0 ? r.lineItems.map((item: any) => ({
        "Vendor Name": r.vendorName || '',
        "Purchase Order#": r.purchaseOrderNumber || '',
        "Received Date": r.date ? new Date(r.date).toISOString().split('T')[0] : '',
        "Billing From": r.billingFrom || '',
        "Purchase Invoice#": r.invoiceNumber || '',
        "DI No": r.diNumber || (r as any).diNo || '',
        "DI Date": item.diDate ? new Date(item.diDate).toISOString().split('T')[0] : '',
        "PACKAGE": item.package || '',
        "CIRCLE": item.circle || '',
        "Subcircle": item.subcircle || '',
        "Temp Code": item.tempCode || '',
        "Item Name": item.itemName || '',
        "Description": item.description || '',
        "LOA Serial No": item.loaSerialNo || '',
        "HSN Code": item.hsnCode || '',
        "Inv Qty": item.quantity || item.invoiceQuantity || 0,
        "Unit": item.unit || '',
        "Rate": item.rate || 0,
        "GST Type": item.gstType || 'Intra State',
        "CGST %": item.cgst || 0,
        "SGST %": item.sgst || 0,
        "IGST %": item.igst || 0,
        "Status": r.status || 'Posted'
      })) : [{
        "Vendor Name": r.vendorName || '',
        "Purchase Order#": r.purchaseOrderNumber || '',
        "Received Date": r.date ? new Date(r.date).toISOString().split('T')[0] : '',
        "Billing From": r.billingFrom || '',
        "Purchase Invoice#": r.invoiceNumber || '',
        "DI No": r.diNumber || (r as any).diNo || '',
        "DI Date": '',
        "PACKAGE": '',
        "CIRCLE": '',
        "Subcircle": '',
        "Temp Code": '',
        "Item Name": '',
        "Description": '',
        "LOA Serial No": '',
        "HSN Code": '',
        "Inv Qty": 0,
        "Unit": '',
        "Rate": 0,
        "GST Type": 'Intra State',
        "CGST %": 0,
        "SGST %": 0,
        "IGST %": 0,
        "Status": r.status || 'Posted'
      }]
    );

    const csvString = stringify(csvData, { header: true });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=purchase_invoices_export.csv');
    res.status(200).send(csvString);
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Failed to export Purchase Invoices',
      error: error.message,
    });
  }
};

export const getPIItemSummary = async (req: Request, res: Response): Promise<void> => {
  try {
    const pipeline = [
      { $unwind: "$lineItems" },
      {
        $group: {
          _id: "$lineItems.tempCode",
          itemName: { $first: "$lineItems.itemName" },
          // Use totalInventory (= quantity as of new enforcement). Fall back to quantity for old records.
          piQuantity: {
            $sum: {
              $toDouble: {
                $cond: [
                  { $gt: [{ $ifNull: ["$lineItems.totalInventory", 0] }, 0] },
                  "$lineItems.totalInventory",
                  "$lineItems.quantity"
                ]
              }
            }
          }
        }
      },
      {
        $lookup: {
          from: "storeinwardentries",
          let: { tempCode: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$tempCode", "$$tempCode"] },
                status: { $nin: ["Draft", "Pending Receipt"] }
              }
            },
            {
              $group: {
                _id: null,
                irQuantity: { 
                  $sum: { 
                    $toDouble: {
                      $cond: [
                        { $gt: [{ $ifNull: ["$totalQty", 0] }, 0] },
                        "$totalQty",
                        "$invoiceQty"
                      ]
                    }
                  } 
                }
              }
            }
          ],
          as: "irData"
        }
      },
      {
        $project: {
          tempCode: "$_id",
          itemName: 1,
          piQuantity: 1,
          irQuantity: { $ifNull: [{ $arrayElemAt: ["$irData.irQuantity", 0] }, 0] },
          _id: 0
        }
      },
      { $sort: { piQuantity: -1 } }
    ];

    const results = await PurchaseInvoice.aggregate(pipeline as any[]);

    res.status(200).json({
      success: true,
      data: results
    });
  } catch (error: any) {
    console.error('Error in getPIItemSummary:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch PI item summary',
      error: error.message
    });
  }
};

export const importPurchaseInvoices = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ success: false, message: 'No CSV file uploaded' });
      return;
    }

    const uploadMode = req.body?.mode === 'update_amount_rate' ? 'update_amount_rate' : 'upsert';
    const parser = parseAndSanitizeCsv(req.file.buffer);

    const rows: any[] = [];
    const errors: string[] = [];
    const tempCodes = new Set<string>();
    const loaSerialNos = new Set<string>();
    const itemNames = new Set<string>();

    for await (const r of parser) {
      const row = r as any;
      const hasAnyValue = Object.values(row).some(val => val !== null && val !== undefined && String(val).trim() !== '');
      if (!hasAnyValue) continue;

      const nRow: any = {};
      for (const key of Object.keys(row)) {
        nRow[key.toLowerCase().replace(/[^a-z0-9]/g, '')] = row[key];
      }
      rows.push(nRow);
      
      const tempCode = nRow['tempcode'];
      const loaSerialNo = nRow['loaserialno'] || nRow['serialno'] || nRow['sku'];
      const itemName = nRow['itemname'];
      
      if (tempCode) tempCodes.add(tempCode);
      if (loaSerialNo) loaSerialNos.add(loaSerialNo);
      if (itemName) itemNames.add(itemName);
    }

    const orConditions: any[] = [];
    if (tempCodes.size > 0) orConditions.push({ 'dynamicData.tempCode': { $in: Array.from(tempCodes) } });
    if (loaSerialNos.size > 0) {
      const loaArr = Array.from(loaSerialNos);
      orConditions.push({ 'dynamicData.loaSerialNo': { $in: loaArr } });
      orConditions.push({ 'dynamicData.sku': { $in: loaArr } });
      orConditions.push({ 'dynamicData.loaSrNo': { $in: loaArr } });
    }
    // Fallback to name regexes only if no tempCodes or loaSerialNos were present
    if (orConditions.length === 0 && itemNames.size > 0) {
      const nameRegexes = Array.from(itemNames).map(n => new RegExp(`^${n}$`, 'i'));
      orConditions.push({ 'dynamicData.name': { $in: nameRegexes } });
    }

    const existingItems = orConditions.length > 0 
      ? await Item.find({ $or: orConditions }).select('_id dynamicData').lean() 
      : [];

    const findItemInMemory = (tCode?: string, name?: string, pkg?: string, circ?: string, loaSrNo?: string, unit?: string) => {
      const isMatch = (a?: string, b?: string) => {
        const valA = (a || '').replace(/\s+/g, '').toLowerCase();
        const valB = (b || '').replace(/\s+/g, '').toLowerCase();
        return valA === valB;
      };

      let circleCandidates = existingItems;
      if (circ) {
        circleCandidates = circleCandidates.filter(i => isMatch(i.dynamicData?.circle, circ));
      }

      // 1. Try to find by unique LOA Serial No first
      if (loaSrNo) {
        const loaMatches = circleCandidates.filter(i => isMatch(i.dynamicData?.loaSerialNo || i.dynamicData?.sku || i.dynamicData?.loaSrNo, loaSrNo));
        if (loaMatches.length === 1) {
          return loaMatches[0];
        }
      }
      
      // 2. If LOA Sr No is missing or wrong, fallback to Core Identity Match
      let candidates = circleCandidates;
      if (tCode) candidates = candidates.filter(i => isMatch(i.dynamicData?.tempCode, tCode));
      if (name) candidates = candidates.filter(i => isMatch(i.dynamicData?.name, name));
      if (pkg) candidates = candidates.filter(i => isMatch(i.dynamicData?.package, pkg));
      
      return candidates.length > 0 ? candidates[0] : null;
    };

    const prMap: Record<string, any> = {};

    // Safely parses a CSV numeric value, stripping commas and non-numeric chars
    const safeNum = (val: any): number => {
      if (val === null || val === undefined || val === '') return 0;
      const cleaned = String(val).replace(/,/g, '').trim();
      const n = parseFloat(cleaned);
      return isNaN(n) ? 0 : n;
    };

    // Safely parses date strings like DD-MM-YYYY, DD/MM/YYYY, or ISO format
    const safeDate = (val: any): string => {
      if (!val) return new Date().toISOString().split('T')[0];
      const str = String(val).trim();
      // Match DD-MM-YYYY or DD/MM/YYYY
      const ddmmyyyy = str.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
      if (ddmmyyyy) {
        const [, d, m, y] = ddmmyyyy;
        return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
      }
      // Match YYYY-MM-DD already fine
      const iso = str.match(/^\d{4}-\d{2}-\d{2}/);
      if (iso) return str.split('T')[0];
      // Fallback: try native Date parse
      const d = new Date(str);
      return isNaN(d.getTime()) ? new Date().toISOString().split('T')[0] : d.toISOString().split('T')[0];
    };

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex];
      const actualRowNumber = rowIndex + 2; // +1 for header, +1 for 0-index
      const prNumber = row['purchaseinvoicenumber'] || row['invoicenumber'] || row['purchaseinvoice'] || row['purchasereceivenumber'] || row['storeinwardnumber'] || row['prnumber'];
      if (!prNumber) {
        errors.push(`Row ${actualRowNumber}: Missing Purchase Invoice Number.`);
        continue;
      }

      if (!prMap[prNumber]) {
        const rawDate = row['date'] || row['receiveddate'];
        const rawDueDate = row['duedate'];
        const rawNotes = row['notes'];
        const rawPaymentTerms = row['paymentterms'];
        prMap[prNumber] = {
          invoiceNumber: prNumber,
          rowNumbers: [],
          purchaseOrderNumber: row['purchaseordernumber'] || row['purchaseorder'] || '',
          date: safeDate(rawDate),
          _hasExplicitDate: Boolean(rawDate && String(rawDate).trim() !== ''),
          dueDate: rawDueDate && String(rawDueDate).trim() !== '' ? safeDate(rawDueDate) : undefined,
          _hasExplicitDueDate: Boolean(rawDueDate && String(rawDueDate).trim() !== ''),
          notes: rawNotes !== undefined ? String(rawNotes) : undefined,
          _hasExplicitNotes: rawNotes !== undefined && String(rawNotes).trim() !== '',
          paymentTerms: rawPaymentTerms && ['Paid', 'Unpaid', 'Lcterm', 'Credit'].includes(String(rawPaymentTerms).trim())
            ? String(rawPaymentTerms).trim()
            : undefined,
          vendorName: row['vendorname'],
          status: row['status'] || 'Posted',
          diNumber: row['dino'] || row['dinumber'] || '',
          billed: (row['billed'] || '').toLowerCase() === 'yes',
          billingCompany: row['billingfrom'] ? { name: row['billingfrom'] } : undefined,
          billingFrom: row['billingfrom'] || '',
          lineItems: [],
        };
      }
      prMap[prNumber].rowNumbers.push(actualRowNumber);

      const itemName = row['itemname'];
      const tempCode = row['tempcode'] || '';
      const loaSerialNo = row['loaserialno'] || row['serialno'] || '';
      const pkg = row['package'] || '';
      const circle = row['circle'] || '';
      const rowUnit = row['unit'] || '';

      if (itemName) {
        const item = findItemInMemory(tempCode, itemName, pkg, circle, loaSerialNo, rowUnit);
        if (!item) {
          errors.push(`Row ${actualRowNumber}: UNRESOLVED_ITEM - Could not find item matching Circle "${circle}", LOA Sr No "${loaSerialNo}", Temp Code "${tempCode}", Unit "${rowUnit}", and Name "${itemName}" in the master list.`);
          continue;
        }
        
        const itemId = item._id;
        const masterUnit = item.dynamicData?.uom || item.dynamicData?.unit;
        
        if (rowUnit && masterUnit && rowUnit.toLowerCase().replace(/\./g, '').trim() !== masterUnit.toLowerCase().replace(/\./g, '').trim()) {
          errors.push(`Row ${actualRowNumber}: Unit Mismatch - Master Item list specifies '${masterUnit}', but you provided '${rowUnit}' for item "${itemName}"`);
          continue;
        }

        const masterLoaSerialNo = item.dynamicData?.loaSerialNo || item.dynamicData?.sku || item.dynamicData?.loaSrNo || '';
        if (loaSerialNo && masterLoaSerialNo && loaSerialNo.toString().trim() !== masterLoaSerialNo.toString().trim()) {
          errors.push(`Row ${actualRowNumber}: LOA Serial No Mismatch - Master Item list specifies '${masterLoaSerialNo}', but you provided '${loaSerialNo}' for item "${itemName}"`);
          continue;
        }

        const qty = safeNum(row['invqty'] || row['invoicequantity'] || row['quantity'] || row['act']);
        const rate = safeNum(row['rate']);
        const hasExplicitRate = row['rate'] !== undefined && String(row['rate']).trim() !== '';
        const rawAmount = safeNum(row['amount'] || row['baseamount'] || row['taxableamount']);
        const hasExplicitRawAmount = (row['amount'] !== undefined && String(row['amount']).trim() !== '') ||
          (row['baseamount'] !== undefined && String(row['baseamount']).trim() !== '') ||
          (row['taxableamount'] !== undefined && String(row['taxableamount']).trim() !== '');
        const hasExplicitGst = row['cgst'] !== undefined || row['sgst'] !== undefined || row['igst'] !== undefined || row['gsttype'] !== undefined;
        const rawHsn = row['hsncode'];
        const hasExplicitHsn = rawHsn !== undefined && String(rawHsn).trim() !== '';
        const rawDesc = row['description'] || row['itemdescription'];
        const hasExplicitDesc = rawDesc !== undefined && String(rawDesc).trim() !== '';
        const amount = qty * rate;

        const rawGstType = (row['gsttype'] || 'Intra State').toUpperCase().replace(/\s/g, '');
        let cgst = safeNum(row['cgst']);
        let sgst = safeNum(row['sgst']);
        let igst = safeNum(row['igst']);

        if (rawGstType === 'INTERSTATE') {
           if (cgst > 0 || sgst > 0) {
             errors.push(`Row ${actualRowNumber}: Tax Structure Mismatch - INTERSTATE cannot have CGST or SGST > 0 for item "${itemName}"`);
             continue;
           }
           igst = igst > 0 ? igst : 18;
           cgst = 0;
           sgst = 0;
        } else {
           if (igst > 0) {
             errors.push(`Row ${actualRowNumber}: Tax Structure Mismatch - INTRASTATE cannot have IGST > 0 for item "${itemName}"`);
             continue;
           }
           igst = 0;
           cgst = cgst > 0 ? cgst : 9;
           sgst = sgst > 0 ? sgst : 9;
        }

        const taxAmount = amount * ((cgst + sgst + igst) / 100);
        const totalAmount = amount + taxAmount;

        prMap[prNumber].lineItems.push({
          rowNumber: actualRowNumber,
          itemId,
          itemName,
          description: row['description'] || row['itemdescription'] || '',
          loaSerialNo,
          diNumber: row['dino'] || row['dinumber'] || '',
          tempCode,
          package: row['package'] || '',
          circle: row['circle'] || '',
          subcircle: row['subcircle'] || '',
          hsnCode: row['hsncode'] || '',
          unit: row['unit'] || '',
          poDate: row['podate'] || undefined,
          poQuantity: safeNum(row['poqty'] || row['poquantity']),
          quantity: qty,
          srt: safeNum(row['srt']),
          act: safeNum(row['act']),
          totalInventory: safeNum(row['totinvqty'] || row['totalinvoicequantity']),
          rate,
          hasExplicitRate,
          rawAmount,
          hasExplicitRawAmount,
          hasExplicitGst,
          hasExplicitHsn,
          hasExplicitDesc,
          amount,
          gstType: row['gsttype'] || 'Intra State',
          cgst,
          sgst,
          igst,
          totalAmount
        });
      }
    }

    if (errors.length > 0) {
      res.status(400).json({
        success: false,
        message: 'Import failed due to validation errors',
        data: { errors }
      });
      return;
    }

    const prNumbers = Object.keys(prMap);
    const poNumbers = Array.from(new Set(prNumbers.map(n => prMap[n].purchaseOrderNumber).filter(Boolean)));
    const diNumbersSet = new Set<string>();
    prNumbers.forEach(n => {
      if (prMap[n].diNumber) diNumbersSet.add(prMap[n].diNumber);
      prMap[n].lineItems.forEach((li: any) => {
        if (li.diNumber) diNumbersSet.add(li.diNumber);
      });
    });
    const diNumbers = Array.from(diNumbersSet);

    // Helper to compare invoice numbers normalizing leading zeros for numeric strings and checking vendor compatibility
    const isInvoiceNumberMatch = (invA?: string, invB?: string, vendorA?: string, vendorB?: string): boolean => {
      if (!invA || !invB) return false;
      const a = String(invA).trim().toLowerCase();
      const b = String(invB).trim().toLowerCase();
      
      let isNumMatch = false;
      if (a === b) {
        isNumMatch = true;
      } else if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
        isNumMatch = a.replace(/^0+/, '') === b.replace(/^0+/, '');
      }

      if (!isNumMatch) return false;

      // If both have vendor names, ensure they don't belong to completely different vendors
      if (vendorA && vendorB) {
        const vA = String(vendorA).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        const vB = String(vendorB).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        if (vA && vB && !vA.includes(vB) && !vB.includes(vA)) {
          return false;
        }
      }
      return true;
    };

    const invRegexConditions: any[] = [];
    const directInvNumbers: string[] = [];

    for (const prNumber of prNumbers) {
      directInvNumbers.push(prNumber);
      if (/^\d+$/.test(prNumber)) {
        const stripped = prNumber.replace(/^0+/, '') || '0';
        invRegexConditions.push(new RegExp(`^0*${stripped}$`, 'i'));
      }
    }

    const piQuery: any = invRegexConditions.length > 0 
      ? { $or: [{ invoiceNumber: { $in: directInvNumbers } }, { invoiceNumber: { $in: invRegexConditions } }] }
      : { invoiceNumber: { $in: directInvNumbers } };

    const [existingPRs, existingPOs, existingDIs] = await Promise.all([
      PurchaseInvoice.find(piQuery),
      poNumbers.length > 0 ? PurchaseOrder.find({ purchaseOrderNumber: { $in: poNumbers }, isDeleted: { $ne: true } }) : [],
      diNumbers.length > 0 ? DI.find({ diNumber: { $in: diNumbers } }) : []
    ]);

    for (const prNumber of prNumbers) {
      const prData = prMap[prNumber];
      if (prData.diNumber) {
        const di = existingDIs.find((d: any) => d.diNumber === prData.diNumber);
        if (di) {
          prData.diId = di._id;
          if (di.purchaseOrderId) {
            prData.purchaseOrderId = di.purchaseOrderId;
            prData.purchaseOrderNumber = di.poNumber;
          }
        } else {
          errors.push(`Validation Error for Invoice# ${prData.invoiceNumber}: DI number "${prData.diNumber}" does not exist in the system.`);
        }
      }

      if (uploadMode !== 'update_amount_rate') {
        prData.lineItems.forEach((li: any) => {
          const itemDiNumber = li.diNumber || prData.diNumber;
          if (!itemDiNumber) return;
          
          const di = existingDIs.find((d: any) => d.diNumber === itemDiNumber);
          if (di) {
            li.diId = di._id;
            if (!prData.diId) {
               prData.diId = di._id;
               if (di.purchaseOrderId) {
                  prData.purchaseOrderId = di.purchaseOrderId;
                  prData.purchaseOrderNumber = di.poNumber;
               }
            }
            const diLine = di.lineItems.find((dli: any) => {
              const itemMatch = (dli.itemId && li.itemId && dli.itemId.toString() === li.itemId.toString()) ||
                (dli.tempCode && li.tempCode && dli.tempCode === li.tempCode) ||
                dli.itemName === li.itemName;
              if (!itemMatch) return false;
              
              const normStr = (v?: string) => (v || '').replace(/\s+/g, '').toLowerCase();
              const circleMatch = (!dli.circle || !li.circle || normStr(dli.circle) === normStr(li.circle));
              const packageMatch = (!dli.package || !li.package || normStr(dli.package) === normStr(li.package));
              const loaMatch = (!dli.loaSerialNo || !li.loaSerialNo || String(dli.loaSerialNo).trim() === String(li.loaSerialNo).trim());
              return circleMatch && packageMatch && loaMatch;
            });
            if (diLine) {
              li.diLineId = (diLine as any)._id;
              if (!li.loaSerialNo && diLine.loaSerialNo) {
                li.loaSerialNo = diLine.loaSerialNo;
              }
              if (!li.circle) li.circle = diLine.circle || di.circle;
              if (!li.package) li.package = diLine.package || di.package;
              if (!li.subcircle) li.subcircle = diLine.subcircle || di.subcircle;
            } else {
              errors.push(`Validation Error for Row ${li.rowNumber}: Could not find matching line inside DI "${itemDiNumber}" for Item "${li.itemName}", Serial "${li.loaSerialNo}", Circle "${li.circle}", Package "${li.package}". Check for typos.`);
            }
          } else if (!prData.diNumber || itemDiNumber !== prData.diNumber) {
             errors.push(`Validation Error for Row ${li.rowNumber}: DI number "${itemDiNumber}" does not exist in the system.`);
          }
        });
      }
    }

    let successCount = 0;
    const globalAffectedItemIds = new Set<string>();

    const chunkArray = <T>(array: T[], size: number): T[][] => {
      const chunked: T[][] = [];
      for (let i = 0; i < array.length; i += size) {
        chunked.push(array.slice(i, i + size));
      }
      return chunked;
    };

    // Collect all existing IDs to exclude from DB checks
    const globalExcludePiIds = [];
    for (const prNumber of prNumbers) {
      const prData = prMap[prNumber];
      let existing = existingPRs.find((p: any) => p.invoiceNumber === prData.invoiceNumber && isInvoiceNumberMatch(p.invoiceNumber, prData.invoiceNumber, p.vendorName, prData.vendorName));
      if (!existing) {
        existing = existingPRs.find((p: any) => isInvoiceNumberMatch(p.invoiceNumber, prData.invoiceNumber, p.vendorName, prData.vendorName));
      }
      if (existing) {
        prData._existingId = existing._id;
        globalExcludePiIds.push(existing._id.toString());
      } else {
        prData._existingId = null;
      }
    }

    const batchConsumptionMap = new Map<string, number>();

    // ── PRE-CALCULATE DI ALLOCATIONS (1 single query instead of hundreds in loop) ──
    const diAllocationMap = new Map<string, Map<string, number>>();
    const allUniqueDiIds = Array.from(new Set(
      prNumbers.flatMap(n => prMap[n].lineItems.map((li: any) => li.diId?.toString()).filter(Boolean))
    ));

    if (allUniqueDiIds.length > 0) {
      const piQuery: any = { 'lineItems.diId': { $in: allUniqueDiIds.map(id => new mongoose.Types.ObjectId(id)) } };
      if (globalExcludePiIds.length > 0) {
        piQuery._id = { $nin: globalExcludePiIds.map(id => new mongoose.Types.ObjectId(id)) };
      }
      const pis = await PurchaseInvoice.find(piQuery)
        .select('lineItems.diId lineItems.diLineId lineItems.quantity lineItems.invoiceQuantity')
        .lean();

      const consumedMap = new Map<string, number>();
      for (const pi of (pis as any[])) {
        for (const line of (pi.lineItems || [])) {
          if (line.diLineId) {
            const lineIdStr = line.diLineId.toString();
            const qty = Number(line.quantity) || Number(line.invoiceQuantity) || 0;
            consumedMap.set(lineIdStr, (consumedMap.get(lineIdStr) || 0) + qty);
          }
        }
      }

      for (const di of existingDIs) {
        const diIdStr = di._id.toString();
        const lineRemainingMap = new Map<string, number>();
        for (const item of (di.lineItems || [])) {
          const lineIdStr = item._id.toString();
          const origQty = Number(item.quantity) || 0;
          const consumedQty = consumedMap.get(lineIdStr) || 0;
          lineRemainingMap.set(lineIdStr, Math.max(0, origQty - consumedQty));
        }
        diAllocationMap.set(diIdStr, lineRemainingMap);
      }
    }

    // ── PASS 1: Validate DI allocations (or existing invoices in update_amount_rate mode) ──
    const getPiLineMatchKey = (l: any) => {
      const circ = (l.circle || '').replace(/\s+/g, '').toLowerCase();
      const loa = String(l.loaSerialNo || '').trim().toLowerCase();
      const temp = (l.tempCode || '').trim().toLowerCase();
      const item = (l.itemId?.toString() || l.itemName || '').trim().toLowerCase();
      return `${circ}__${loa}__${temp}__${item}`;
    };

    if (uploadMode === 'update_amount_rate') {
      for (const prNumber of prNumbers) {
        const prData = prMap[prNumber];
        if (!prData._existingId) {
          errors.push(`Purchase Invoice "${prData.invoiceNumber}" not found in the system. "Update Amount / Rate Only" mode only updates existing invoices.`);
          continue;
        }
        const existingDoc = existingPRs.find((p: any) => p._id.toString() === prData._existingId.toString());
        const existingKeys = new Set((existingDoc?.lineItems || []).map(getPiLineMatchKey));
        for (const li of prData.lineItems) {
          if (!existingKeys.has(getPiLineMatchKey(li))) {
            errors.push(`Row ${li.rowNumber}: Item "${li.itemName}" (Circle: "${li.circle}", Serial: "${li.loaSerialNo}") not found inside existing Invoice "${prData.invoiceNumber}".`);
          }
        }
      }
    } else {
    for (const prNumber of prNumbers) {
      const prData = prMap[prNumber];

      if (prData.purchaseOrderNumber) {
        const po = existingPOs.find(p => p.purchaseOrderNumber === prData.purchaseOrderNumber);
        if (po) {
          prData.purchaseOrderId = po._id;
          
          for (const li of prData.lineItems) {
            const poLine = po.lineItems.find((pl: any) => 
              (pl.itemId && li.itemId && pl.itemId.toString() === li.itemId.toString()) || 
              (pl.itemName === li.itemName)
            );
            
            if (poLine) {
              if (li.quantity > poLine.quantity) {
                errors.push(`Row ${li.rowNumber}: Inv Qty (${li.quantity}) cannot exceed remaining PO Qty (${poLine.quantity}) for item "${li.itemName}"`);
              }
            }
          }
        }
      }

      const diLinesToConsume = prData.lineItems
        .filter((i: any) => i.diId && i.diLineId)
        .map((i: any) => ({ 
          lineId: i.diLineId.toString(), 
          quantity: Number(i.quantity) || 0, 
          diIdForValidation: i.diId.toString(),
          itemName: `${i.itemName} (DI: ${i.diNumber || prData.diNumber || 'N/A'}, Temp Code: ${i.tempCode || 'N/A'}, LOA Sr No: ${i.loaSerialNo || 'N/A'}, Circle: ${i.circle || 'N/A'}, Package: ${i.package || 'N/A'})` 
        }));

      if (diLinesToConsume.length > 0) {
        // Group lines by diId
        const diIdMap = new Map<string, any[]>();
        diLinesToConsume.forEach((li: any) => {
          if (!diIdMap.has(li.diIdForValidation)) diIdMap.set(li.diIdForValidation, []);
          diIdMap.get(li.diIdForValidation)?.push(li);
        });
        
        for (const [diIdForConsumption, lines] of diIdMap.entries()) {
          try {
            await ValidationService.validateConsumption(
              diIdForConsumption, 
              lines, 
              globalExcludePiIds, 
              batchConsumptionMap,
              diAllocationMap.get(diIdForConsumption)
            );
            prData._diIdForConsumption = diIdForConsumption;
          } catch (err: any) {
            const splitErrors = err.message.split('\n');
            for (const splitErr of splitErrors) {
              errors.push(`Validation Error for Invoice# ${prData.invoiceNumber}: ${splitErr}`);
            }
          }
        }
      }
    }
    }

    if (errors.length > 0) {
      res.status(400).json({
        success: false,
        message: 'Import failed due to validation errors',
        data: { errors }
      });
      return;
    }

    // ── PASS 2: All validations passed — upsert everything ──────────────────
    const prChunks = chunkArray(prNumbers, 25);
    
    // Transactions disabled entirely to support Atlas M0/M2/M5 shared proxies
    const session = undefined;

    try {
    for (const chunk of prChunks) {
      await Promise.all(chunk.map(async (prNumber) => {
        const prData = prMap[prNumber];
        const diIdForConsumption = prData._diIdForConsumption || null;

        // Upsert: update existing or create new
        const {
          _existingId,
          _diIdForConsumption,
          rowNumbers,
          _hasExplicitDate,
          _hasExplicitDueDate,
          _hasExplicitNotes,
          ...prPayload
        } = prData;

        // Check if invoice already exists
        let existingDoc = _existingId 
          ? (existingPRs.find((p: any) => p._id.toString() === _existingId.toString()) || 
             existingPRs.find((p: any) => isInvoiceNumberMatch(p.invoiceNumber, prData.invoiceNumber, p.vendorName, prData.vendorName)))
          : null;
        if (!existingDoc) {
          existingDoc = existingPRs.find((p: any) => isInvoiceNumberMatch(p.invoiceNumber, prData.invoiceNumber, p.vendorName, prData.vendorName)) || null;
        }
        const incomingLines = prData.lineItems || [];
        const incomingCircles = new Set(
          incomingLines.map((l: any) => (l.circle || '').trim().toLowerCase()).filter(Boolean)
        );

        let finalLineItems = incomingLines;

        if (uploadMode === 'update_amount_rate' && existingDoc) {
          const incomingByKey = new Map<string, any>();
          for (const inLi of incomingLines) {
            incomingByKey.set(getPiLineMatchKey(inLi), inLi);
          }

          const updatedLineItems = (existingDoc.lineItems || []).map((rawLi: any) => {
            const li = rawLi.toObject ? rawLi.toObject() : { ...rawLi };
            const inLi = incomingByKey.get(getPiLineMatchKey(li));
            if (!inLi) return li;

            const existingQty = Number(li.quantity || 0);
            const shouldRecalcMoney = inLi.hasExplicitRate || inLi.hasExplicitRawAmount || inLi.hasExplicitGst;
            const newRate = inLi.hasExplicitRate
              ? inLi.rate
              : (inLi.hasExplicitRawAmount && existingQty > 0 ? inLi.rawAmount / existingQty : Number(li.rate || 0));
            const newAmount = inLi.hasExplicitRawAmount && !inLi.hasExplicitRate
              ? inLi.rawAmount
              : (shouldRecalcMoney ? existingQty * newRate : Number(li.amount || 0));
            const cgst = inLi.hasExplicitGst ? Number(inLi.cgst || 0) : Number(li.cgst || 0);
            const sgst = inLi.hasExplicitGst ? Number(inLi.sgst || 0) : Number(li.sgst || 0);
            const igst = inLi.hasExplicitGst ? Number(inLi.igst || 0) : Number(li.igst || 0);
            const gstType = inLi.hasExplicitGst ? inLi.gstType : li.gstType;
            const newTaxAmt = newAmount * ((cgst + sgst + igst) / 100);
            const newTotalAmount = shouldRecalcMoney ? (newAmount + newTaxAmt) : Number(li.totalAmount || newAmount + newTaxAmt);

            return {
              ...li,
              rate: newRate,
              amount: newAmount,
              cgst,
              sgst,
              igst,
              gstType,
              totalAmount: newTotalAmount,
              ...(inLi.hasExplicitHsn ? { hsnCode: inLi.hsnCode } : {}),
              ...(inLi.hasExplicitDesc ? { description: inLi.description } : {})
            };
          });

          const subTotal = updatedLineItems.reduce((sum: number, li: any) => sum + (Number(li.amount) || 0), 0);
          const taxAmount = updatedLineItems.reduce((sum: number, li: any) => {
            const lineTax = (Number(li.totalAmount) || Number(li.amount) || 0) - (Number(li.amount) || 0);
            return sum + (lineTax > 0 ? lineTax : 0);
          }, 0);
          const total = subTotal + taxAmount;
          const amountPaid = Number(existingDoc.amountPaid) || 0;
          const balanceDue = total - amountPaid;

          const headerUpdate: any = {
            lineItems: updatedLineItems,
            subTotal,
            taxAmount,
            total,
            balanceDue,
            ...(_hasExplicitDate ? { date: prData.date } : {}),
            ...(_hasExplicitDueDate && prData.dueDate ? { dueDate: prData.dueDate } : {}),
            ...(_hasExplicitNotes ? { notes: prData.notes } : {}),
            ...(prData.paymentTerms ? { paymentTerms: prData.paymentTerms } : {})
          };

          await PurchaseInvoice.findByIdAndUpdate(
            existingDoc._id,
            { $set: headerUpdate },
            { session: session || undefined }
          );
          successCount++;

          // Sync safe fields on existing StoreInwardEntry records in-place without altering quantities/status/stock
          for (const li of updatedLineItems) {
            if (!incomingByKey.has(getPiLineMatchKey(li))) continue;
            const inwardFilter: any = {
              purchaseInvoiceId: existingDoc._id,
              ...(li.itemId ? { itemId: li.itemId } : { itemName: li.itemName }),
              ...(li.circle ? { circle: new RegExp(`^${String(li.circle).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') } : {})
            };
            await StoreInwardEntry.updateMany(
              inwardFilter,
              {
                $set: {
                  rate: li.rate,
                  taxableAmount: li.amount,
                  amount: li.totalAmount || li.amount,
                  cgst: li.cgst,
                  sgst: li.sgst,
                  igst: li.igst,
                  ...(li.hsnCode ? { hsnCode: li.hsnCode } : {}),
                  ...(li.description ? { itemDescription: li.description } : {}),
                  ...(_hasExplicitDate ? { invoiceDate: prData.date } : {})
                }
              },
              { session: session || undefined }
            );
            if (li.itemId) globalAffectedItemIds.add(li.itemId.toString());
          }
          return;
        }

        if (existingDoc && existingDoc.lineItems && existingDoc.lineItems.length > 0) {
          const getLineKey = (l: any) => {
            const circ = (l.circle || '').trim().toLowerCase();
            const loa = String(l.loaSerialNo || '').trim().toLowerCase();
            const temp = (l.tempCode || '').trim().toLowerCase();
            const item = (l.itemId?.toString() || l.itemName || '').trim().toLowerCase();
            return `${circ}__${loa}__${temp}__${item}`;
          };

          const incomingKeys = new Set(incomingLines.map(getLineKey));

          // Retain existing lines that are NOT being overwritten by incoming lines
          // (e.g. lines belonging to other circles like Rampur, or items not in this CSV)
          const preservedExistingLines = existingDoc.lineItems
            .map((li: any) => (li.toObject ? li.toObject() : li))
            .filter((li: any) => !incomingKeys.has(getLineKey(li)));

          finalLineItems = [...preservedExistingLines, ...incomingLines];

          // Recalculate totals across all merged lines
          const subTotal = finalLineItems.reduce((sum: number, li: any) => sum + (Number(li.amount) || 0), 0);
          const taxAmount = finalLineItems.reduce((sum: number, li: any) => {
            const lineTax = (Number(li.totalAmount) || Number(li.amount) || 0) - (Number(li.amount) || 0);
            return sum + (lineTax > 0 ? lineTax : 0);
          }, 0);
          const total = subTotal + taxAmount;
          const amountPaid = Number(existingDoc.amountPaid) || 0;
          const balanceDue = total - amountPaid;

          prPayload.lineItems = finalLineItems;
          prPayload.subTotal = subTotal;
          prPayload.taxAmount = taxAmount;
          prPayload.total = total;
          prPayload.balanceDue = balanceDue;

          // Merge DI Number reference if different
          if (existingDoc.diNumber && prData.diNumber && !existingDoc.diNumber.includes(prData.diNumber)) {
            prPayload.diNumber = `${existingDoc.diNumber}, ${prData.diNumber}`;
          } else {
            prPayload.diNumber = prData.diNumber || existingDoc.diNumber;
          }
        }

        const targetInvoiceNumber = existingDoc ? existingDoc.invoiceNumber : prData.invoiceNumber;
        if (existingDoc) {
          prPayload.invoiceNumber = existingDoc.invoiceNumber;
        }

        const filter = _existingId ? { _id: _existingId } : { invoiceNumber: targetInvoiceNumber };
        const savedPr = await PurchaseInvoice.findOneAndUpdate(
          filter,
          { $set: prPayload },
          { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, session: session || undefined }
        );
        successCount++;

        // Link Relations
        if (diIdForConsumption) {
          await RelationsService.linkDocuments(diIdForConsumption, 'DispatchInstruction', savedPr._id.toString(), 'PurchaseInvoice', 'CONSUMES', session);
        }
        if (savedPr.purchaseOrderId) {
          await RelationsService.linkDocuments(savedPr.purchaseOrderId.toString(), 'PurchaseOrder', savedPr._id.toString(), 'PurchaseInvoice', 'CONSUMES', session);
        }

        // Recreate Store Receipts for the imported lines/circle
        // If updating an existing invoice that has lines from other circles, only remove store receipts for the incoming circle(s)
        if (_existingId) {
          if (incomingCircles.size > 0) {
            const circleRegexes = Array.from(incomingCircles).map(c => new RegExp(`^${c}$`, 'i'));
            await StoreInwardEntry.deleteMany(
              { purchaseInvoiceId: savedPr._id, circle: { $in: circleRegexes } },
              { session: session || undefined }
            );
          } else {
            await StoreInwardEntry.deleteMany({ purchaseInvoiceId: savedPr._id }, { session: session || undefined });
          }
        }

        // Generate Store Receipts only for the incoming lines
        if (incomingLines.length > 0) {
          const inwardEntries = incomingLines.map((item: any) => ({
            purchaseInvoiceId: savedPr._id,
            purchaseOrderId: savedPr.purchaseOrderId,
            poNumber: savedPr.purchaseOrderNumber,
            poDate: item.poDate,
            billingFrom: savedPr.billingCompany?.name || (savedPr as any).billingFrom,
            vendorName: savedPr.vendorName,
            invoiceNumber: savedPr.invoiceNumber,
            invoiceDate: savedPr.date,
            diRefNo: item.diNumber || savedPr.diNumber || (savedPr as any).diNo,
            diId: item.diId || (savedPr as any).diId,
            circle: item.circle,
            subcircle: item.subcircle,
            package: item.package,
            unit: item.unit,
            invoiceQty: item.invoiceQuantity || item.quantity,
            totalQty: item.totalInvoiceQuantity || item.totalInventory,
            rate: item.rate,
            amount: item.totalAmount || item.amount,
            tempCode: item.tempCode,
            itemId: item.itemId,
            itemName: item.itemName,
            itemDescription: item.itemDescription,
            hsnCode: item.hsnCode,
            cgst: item.cgst,
            sgst: item.sgst,
            igst: item.igst,
            taxableAmount: item.amount,
            serialNumber: item.loaSerialNo,
            status: 'Pending Receipt',
            packingList: [{ packType: 'BOX', quantity: item.invoiceQuantity || item.quantity || 0 }]
          }));
          await StoreInwardEntry.insertMany(inwardEntries, { session });
        }

        // Queue rebuild summary for imported items
        if (incomingLines.length > 0) {
          for (const item of incomingLines) {
            if (item.itemId) globalAffectedItemIds.add(item.itemId.toString());
          }
        }
      }));
    }

    } catch (error) {
      throw error;
    }

    res.status(200).json({
      success: true,
      message: 'Import processed',
      data: { successCount, errors: [] }
    });

    const uniqueItemIds = Array.from(globalAffectedItemIds);
    setTimeout(() => {
      (async () => {
        for (let i = 0; i < uniqueItemIds.length; i += 10) {
          const chunk = uniqueItemIds.slice(i, i + 10);
          await Promise.all(chunk.map(id => SummaryService.rebuildForItem(id).catch(console.error)));
        }
      })();
    }, 500);

  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to import Purchase Invoices',
      error: error.message,
    });
  }
};
