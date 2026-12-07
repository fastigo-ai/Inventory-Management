import { Request, Response } from 'express';
import { JmcRegister } from './jmc.schema';
import { asyncHandler } from '../../core/utils/asyncHandler';
import { ApiResponse } from '../../core/utils/ApiResponse';
import {
  buildRegisterExportFilter,
  generateRegisterExcelBuffer,
} from '../../core/utils/registerExport.helper';

export const exportJmcExcel = asyncHandler(async (req: Request, res: Response) => {
  const user = (req as any).user;
  const filter = buildRegisterExportFilter(req.query, user, 'jmcNumber');

  const jmcs = await JmcRegister.find(filter).populate('contractorId items.itemId').lean();

  if (!jmcs || jmcs.length === 0) {
    return res.status(404).json(new ApiResponse(404, null, 'No JMCs found for export'));
  }

  const buf = await generateRegisterExcelBuffer(jmcs, {
    numberField: 'jmcNumber',
    numberLabel: 'JMC Number :',
    qtyHeader: 'JMC Qty',
    sheetName: 'JMC Export',
    getQty: (item: any) => item.approvedQty || item.claimedQty || item.quantity || 0,
  });

  res.setHeader('Content-Disposition', 'attachment; filename="Jmc_Export.xlsx"');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  return res.send(buf);
});
