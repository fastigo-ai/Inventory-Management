import { Request, Response } from 'express';
import { WipRequiredRegister } from './wipRequired.schema';
import { asyncHandler } from '../../core/utils/asyncHandler';
import { ApiResponse } from '../../core/utils/ApiResponse';
import {
  buildRegisterExportFilter,
  generateRegisterExcelBuffer,
} from '../../core/utils/registerExport.helper';

export const exportWipRequiredExcel = asyncHandler(async (req: Request, res: Response) => {
  const user = (req as any).user;
  const filter = buildRegisterExportFilter(req.query, user, 'wipRequiredNumber');

  const wips = await WipRequiredRegister.find(filter).populate('contractorId items.itemId').lean();

  if (!wips || wips.length === 0) {
    return res.status(404).json(new ApiResponse(404, null, 'No WIP Requireds found for export'));
  }

  const buf = await generateRegisterExcelBuffer(wips, {
    numberField: 'wipRequiredNumber',
    numberLabel: 'WIP Required Number :',
    qtyHeader: 'Claimed Qty',
    sheetName: 'WIP Export',
    getQty: (item: any) =>
      item.approvedWipQty || item.approvedQty || item.newWipQty || item.claimedQty || item.quantity || 0,
  });

  res.setHeader('Content-Disposition', 'attachment; filename="WipRequired_Export.xlsx"');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  return res.send(buf);
});
