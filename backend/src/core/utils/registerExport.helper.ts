import mongoose from 'mongoose';
import * as xlsx from 'xlsx';
import Item from '../../modules/items/item.model';

const SUB_STORE_MAP: Record<string, string[]> = {
  Solan: ['Solan', 'Kumarhatti', 'Nalagarh'],
  Nahan: ['Nahan'],
  Rohru: ['Rohru'],
  Rampur: ['Rampur'],
};

export interface RegisterExportConfig {
  numberField: 'jmcNumber' | 'wipNumber' | 'wipRequiredNumber';
  numberLabel: string;
  qtyHeader: string;
  sheetName: string;
  getQty: (item: any) => number;
}

export function buildRegisterExportFilter(
  query: Record<string, any>,
  user: any,
  numberField: string
): Record<string, any> {
  const {
    contractorId,
    startDate,
    endDate,
    search,
    location,
    feeder,
    division,
    subDivision,
    subStation,
    circle,
  } = query;

  const filter: Record<string, any> = {};
  const isAdmin =
    user?.role?.name === 'Admin' ||
    user?.role?.name === 'Super Admin' ||
    user?.role?.permissions?.includes('*');

  if (user && user.role?.name === 'Contractor' && user.contractorId) {
    filter.contractorId = new mongoose.Types.ObjectId(user.contractorId);
  } else if (contractorId && contractorId !== 'All') {
    filter.contractorId = new mongoose.Types.ObjectId(contractorId as string);
  }

  if (!isAdmin && user?.assignedCircle) {
    const allowedCircles = SUB_STORE_MAP[user.assignedCircle] || [user.assignedCircle];
    filter.circle = { $in: allowedCircles.map((c) => new RegExp(`^${c}$`, 'i')) };
  } else if (circle) {
    filter.circle = { $regex: new RegExp(circle as string, 'i') };
  }

  if (startDate || endDate) {
    filter.date = {};
    if (startDate) filter.date.$gte = new Date(startDate as string);
    if (endDate) {
      const end = new Date(endDate as string);
      end.setHours(23, 59, 59, 999);
      filter.date.$lte = end;
    }
  }

  if (location) filter.location = { $regex: new RegExp(location as string, 'i') };
  if (feeder) filter.feeder = { $regex: new RegExp(feeder as string, 'i') };
  if (division) filter.division = { $regex: new RegExp(division as string, 'i') };
  if (subDivision) filter.subDivision = { $regex: new RegExp(subDivision as string, 'i') };
  if (subStation) filter.subStation = { $regex: new RegExp(subStation as string, 'i') };

  if (search && String(search).trim() !== '') {
    const searchRegex = new RegExp(String(search).trim(), 'i');
    filter.$or = [
      { [numberField]: searchRegex },
      { drawingNo: searchRegex },
      { package: searchRegex },
      { location: searchRegex },
      { feeder: searchRegex },
      { circle: searchRegex },
      { division: searchRegex },
      { subDivision: searchRegex },
    ];
  }

  return filter;
}

function getContractorName(doc: any): string {
  const c = doc.contractorId;
  if (!c) return '';
  return (
    c.name ||
    c.vendorName ||
    c.dynamicData?.companyName ||
    c.dynamicData?.name ||
    ''
  );
}

function matchesMasterItem(docItem: any, masterItem: any, activity: string): boolean {
  if (docItem.itemId && docItem.itemId._id && masterItem._id) {
    return docItem.itemId._id.toString() === masterItem._id.toString();
  }

  const actMatch =
    String(docItem.activity || '').trim().toLowerCase() ===
    String(activity || '').trim().toLowerCase();
  if (!actMatch) return false;

  const d = masterItem.dynamicData || {};
  const mTemp = String(d.tempCode || masterItem.tempCode || '').trim();
  const mLoa = String(d.loaSrNo || d.loaSerialNo || d.sku || masterItem.sku || '').trim();
  const mDesc = String(d.description || d.itemDescription || d.name || '').trim().toLowerCase();

  const iTemp = String(docItem.tempCode || '').trim();
  const iLoa = String(docItem.loaSrNo || docItem.loaSerialNo || '').trim();
  const iDesc = String(docItem.description || docItem.itemDescription || '').trim().toLowerCase();

  if (iTemp && iLoa && mTemp && mLoa) return iTemp === mTemp && iLoa === mLoa;
  if (iTemp && mTemp) return iTemp === mTemp && iDesc === mDesc;
  if (iLoa && mLoa) return iLoa === mLoa && iDesc === mDesc;
  return iDesc === mDesc;
}

function buildFallbackKey(item: any): string {
  const loa = String(item.loaSrNo || item.loaSerialNo || '').trim().toLowerCase();
  const temp = String(item.tempCode || '').trim().toLowerCase();
  const desc = String(item.description || item.itemDescription || '').trim().toLowerCase();
  return `${loa}|${temp}|${desc}`;
}

export async function generateRegisterExcelBuffer(
  docs: any[],
  config: RegisterExportConfig
): Promise<Buffer> {
  const uniqueActivities = new Set<string>();
  const docCircles = new Set<string>();

  docs.forEach((doc: any) => {
    if (doc.circle) docCircles.add(doc.circle);
    (doc.items || []).forEach((item: any) => {
      if (item.activity && String(item.activity).trim() !== '') {
        uniqueActivities.add(String(item.activity).trim());
      }
    });
  });

  const itemFilter: any = {};
  if (docCircles.size > 0) {
    itemFilter['dynamicData.circle'] = {
      $in: Array.from(docCircles).map((c) => new RegExp(`^${c}$`, 'i')),
    };
  }
  const masterItems = await Item.find(itemFilter).lean();

  const itemsByActivity: Record<string, any[]> = {};
  Array.from(uniqueActivities).forEach((act) => {
    itemsByActivity[act] = [];
  });

  masterItems.forEach((item: any) => {
    const act = item.dynamicData?.activity ? String(item.dynamicData.activity).trim() : '';
    if (!act) return;
    if (uniqueActivities.has(act)) {
      itemsByActivity[act].push(item);
    } else {
      const lowerAct = act.toLowerCase();
      for (const uAct of uniqueActivities) {
        if (uAct.toLowerCase() === lowerAct) {
          itemsByActivity[uAct].push(item);
          break;
        }
      }
    }
  });

  // 5 leading columns align metadata values directly above item quantity columns (col index 5+)
  const circleRow: any[] = ['Name Of Circle :', '', '', '', ''];
  const subCircleRow: any[] = ['Name Of Sub Circle :', '', '', '', ''];
  const divRow: any[] = ['Name Of Division :', '', '', '', ''];
  const subDivRow: any[] = ['Name Of Sub/Division :', '', '', '', ''];
  const subStnRow: any[] = ['Name Of Sub/Station :', '', '', '', ''];
  const feederRow: any[] = ['Name Of Feeder :', '', '', '', ''];
  const locRow: any[] = ['Location :', '', '', '', ''];
  const drawRow: any[] = ['Drawing No :', '', '', '', ''];
  const contractorRow: any[] = ['Name of Contractor', '', '', '', ''];
  const numberRow: any[] = [config.numberLabel, '', '', '', ''];
  const dateRow: any[] = ['Date :', '', '', '', ''];
  const statusRow: any[] = ['Status :', '', '', '', ''];

  docs.forEach((doc: any) => {
    circleRow.push(doc.circle || '');
    subCircleRow.push(doc.subCircle || '');
    divRow.push(doc.division || '');
    subDivRow.push(doc.subDivision || '');
    subStnRow.push(doc.subStation || '');
    feederRow.push(doc.feeder || '');
    locRow.push(doc.location || '');
    drawRow.push(doc.drawingNo || doc.package || '');
    contractorRow.push(getContractorName(doc));
    numberRow.push(doc[config.numberField] || '');
    dateRow.push(doc.date ? new Date(doc.date).toISOString().split('T')[0] : '');
    statusRow.push(doc.status || '');
  });

  const wsData: any[][] = [
    circleRow,
    subCircleRow,
    divRow,
    subDivRow,
    subStnRow,
    feederRow,
    locRow,
    drawRow,
    contractorRow,
    numberRow,
    dateRow,
    statusRow,
  ];

  const headerRow: any[] = ['SR.NO.', 'LOA SR.NO.', 'Material Code', 'Description', 'Unit'];
  docs.forEach(() => headerRow.push(config.qtyHeader));
  wsData.push(headerRow);

  let srNo = 1;
  Array.from(uniqueActivities).forEach((activity) => {
    wsData.push([activity, '', '', '', '']);

    const activityItems = itemsByActivity[activity] || [];
    const matchedDocItems = new Set<any>();

    activityItems.forEach((masterItem: any) => {
      const d = masterItem.dynamicData || {};
      const tempCode = d.tempCode || masterItem.tempCode || '';
      const loaSrNo = d.loaSrNo || d.loaSerialNo || d.sku || masterItem.sku || '';

      const row: any[] = [
        srNo++,
        loaSrNo,
        tempCode,
        d.description || d.itemDescription || d.name || '',
        d.unit || d.uom || '',
      ];

      docs.forEach((doc: any) => {
        const docItem = (doc.items || []).find((i: any) => matchesMasterItem(i, masterItem, activity));
        if (docItem) {
          matchedDocItems.add(docItem);
          const qty = config.getQty(docItem);
          row.push(qty > 0 ? qty : 0);
        } else {
          row.push(0);
        }
      });

      wsData.push(row);
    });

    // Include any DB items in this activity that didn't match a master item
    const unmatchedByKey = new Map<string, any>();
    docs.forEach((doc: any) => {
      (doc.items || []).forEach((i: any) => {
        if (matchedDocItems.has(i)) return;
        const actMatch =
          String(i.activity || '').trim().toLowerCase() === activity.trim().toLowerCase();
        if (!actMatch) return;
        const key = buildFallbackKey(i);
        if (!unmatchedByKey.has(key)) {
          unmatchedByKey.set(key, i);
        }
      });
    });

    unmatchedByKey.forEach((sampleItem, key) => {
      const row: any[] = [
        srNo++,
        sampleItem.loaSrNo || sampleItem.loaSerialNo || '',
        sampleItem.tempCode || '',
        sampleItem.description || sampleItem.itemDescription || '',
        sampleItem.unit || '',
      ];

      docs.forEach((doc: any) => {
        const docItem = (doc.items || []).find((i: any) => {
          if (matchedDocItems.has(i)) return false;
          const actMatch =
            String(i.activity || '').trim().toLowerCase() === activity.trim().toLowerCase();
          return actMatch && buildFallbackKey(i) === key;
        });
        const qty = docItem ? config.getQty(docItem) : 0;
        row.push(qty > 0 ? qty : 0);
      });

      wsData.push(row);
    });
  });

  const ws = xlsx.utils.aoa_to_sheet(wsData);
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, config.sheetName);

  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
