import mongoose, { ClientSession } from 'mongoose';
import { ContractorWorkOrder } from '../contractors/contractorWorkOrder.schema';
import { ApiError } from '../../core/utils/ApiError';

export const applyDemandQtyToWorkOrder = async (
  workOrderId: string | mongoose.Types.ObjectId,
  drawingNumber: string,
  itemsToDemand: any[],
  session: ClientSession,
  isReverting = false
) => {
  const wo = await ContractorWorkOrder.findById(workOrderId).session(session);
  if (!wo) throw new ApiError(404, 'Work Order not found');

  const woDrawingSet = new Set((wo.drawings || []).map((d: any) => String(d.drawingNumber).trim()));
  const headerDrawings = String(drawingNumber || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const hd of headerDrawings) {
    if (!woDrawingSet.has(hd)) {
      throw new ApiError(400, `Drawing Number ${hd} not found on Work Order`);
    }
  }

  for (const requestedItem of itemsToDemand) {
    const qtyChange = Number(requestedItem.demandQty) || 0;
    if (qtyChange === 0) continue;

    const itemDrawing = String(requestedItem.drawingNumber || headerDrawings[0] || drawingNumber || '').trim();
    if (requestedItem.drawingNumber && !woDrawingSet.has(itemDrawing)) {
      throw new ApiError(400, `Drawing Number ${itemDrawing} not found on Work Order`);
    }

    const actualChange = isReverting ? -qtyChange : qtyChange;

    const baseMatch = (i: any) =>
      String(i.itemId) === String(requestedItem.itemId) &&
      i.tempCode === requestedItem.tempCode &&
      i.activity === requestedItem.activity &&
      i.loaSrNo === (requestedItem.loaSrNo || requestedItem.loaSerialNo);

    // Prefer exact drawingNumber match; fallback to untagged legacy WO items (no drawingNumber on item)
    const woItem =
      wo.items.find((i: any) => baseMatch(i) && i.drawingNumber && String(i.drawingNumber).trim() === itemDrawing) ||
      wo.items.find((i: any) => baseMatch(i) && !i.drawingNumber) ||
      wo.items.find((i: any) => baseMatch(i));

    if (!woItem) {
      if (requestedItem.isExtraFromMin) {
        continue;
      }
      throw new ApiError(400, `Item ${requestedItem.tempCode} not found in Work Order`);
    }

    if (!isReverting) {
      // const available = (woItem.woQty || 0) - (woItem.demandedQty || 0);
      // if (qtyChange > available) {
      //   throw new ApiError(400, `Quantity exceeded for ${requestedItem.tempCode}. Available: ${available}, Requested: ${qtyChange}`);
      // }
    }

    woItem.demandedQty = (woItem.demandedQty || 0) + actualChange;
  }

  await wo.save({ session });
};
