"use client";

import React, { useState, useEffect, useMemo } from 'react';
import { getItemMatrixSummary } from '@/features/reports/api/reports.api';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { useUrlFilters } from '@/shared/hooks/useUrlFilters';
import Select from 'react-select';

export default function ItemSummaryMatrixPage() {
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters from URL
  const { filters, setFilter, setFilters, debouncedFilters } = useUrlFilters({
    packageFilter: '',
    circleFilter: '',
    targetCircle: 'ALL',
    search: '',
    page: '1',
    limit: '50'
  }, 500);

  // Column Visibility Toggles (Choose by Tick options)
  const [showDi, setShowDi] = useState(true);
  const [showMrn, setShowMrn] = useState(true);
  const [showMhrov, setShowMhrov] = useState(true);
  const [showImc, setShowImc] = useState(true);
  const [showSupplyBill, setShowSupplyBill] = useState(true);
  const [showErectionBill, setShowErectionBill] = useState(true);
  const [showContractorBill, setShowContractorBill] = useState(true);
  const [showWipConsumed, setShowWipConsumed] = useState(true);
  const [showWipRequired, setShowWipRequired] = useState(true);

  const [totalItems, setTotalItems] = useState(0);

  // Selection State
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());

  // Reset selection when data changes
  useEffect(() => {
    setSelectedItems(new Set());
  }, [data]);

  useEffect(() => {
    const fetchReport = async () => {
      try {
        setLoading(true);
        const res = await getItemMatrixSummary({
          package: debouncedFilters.packageFilter || undefined,
          circle: debouncedFilters.circleFilter || undefined,
          targetCircle: debouncedFilters.targetCircle || undefined,
          search: debouncedFilters.search || undefined,
          page: Number(debouncedFilters.page),
          limit: Number(debouncedFilters.limit)
        });
        if (res.success && res.data) {
          setData(res.data.items);
          setTotalItems(res.data.pagination.totalItems);
        }
      } catch (err) {
        console.error('Failed to fetch item matrix report:', err);
      } finally {
        setLoading(false);
      }
    };
    fetchReport();
  }, [debouncedFilters]);

  // Derived options for Circle and Target Circle based on selected packages
  const selectedPackages = filters.packageFilter ? filters.packageFilter.split(',').filter(Boolean) : [];
  
  const circleOptions = useMemo(() => {
    const showP1 = selectedPackages.length === 0 || selectedPackages.includes('Package 1(S/N)');
    const showP2 = selectedPackages.length === 0 || selectedPackages.includes('Package 2(R/R)');
    const opts = [];
    if (showP1) {
      opts.push({ value: 'Solan', label: 'Solan' });
      opts.push({ value: 'Nahan', label: 'Nahan' });
    }
    if (showP2) {
      opts.push({ value: 'Rampur', label: 'Rampur' });
      opts.push({ value: 'Rohru', label: 'Rohru' });
    }
    return opts;
  }, [selectedPackages]);

  const targetCircleOptions = useMemo(() => {
    const showP1 = selectedPackages.length === 0 || selectedPackages.includes('Package 1(S/N)');
    const showP2 = selectedPackages.length === 0 || selectedPackages.includes('Package 2(R/R)');
    const opts = [];
    if (showP1) {
      opts.push({ value: 'SOLAN', label: 'Solan Balances' });
      opts.push({ value: 'NAHAN', label: 'Nahan Balances' });
    }
    if (showP2) {
      opts.push({ value: 'RAMPUR', label: 'Rampur Balances' });
      opts.push({ value: 'ROHRU', label: 'Rohru Balances' });
    }
    opts.push({ value: 'ALL', label: 'All Circles Combined' });
    return opts;
  }, [selectedPackages]);


  // Totals for current page
  const totals = useMemo(() => {
    const selectedRows = selectedItems.size > 0 
      ? data.filter((r, i) => selectedItems.has(r.tempCode || String(i)))
      : data;

    return selectedRows.reduce((acc, r) => {
      acc.solanLoa += (r.solanLoaQty || 0);
      acc.solanBom += (r.solanBomQty || 0);
      acc.nahanLoa += (r.nahanLoaQty || 0);
      acc.nahanBom += (r.nahanBomQty || 0);
      acc.rampurLoa += (r.rampurLoaQty || 0);
      acc.rampurBom += (r.rampurBomQty || 0);
      acc.rohruLoa += (r.rohruLoaQty || 0);
      acc.rohruBom += (r.rohruBomQty || 0);

      acc.dispatchedSolan += (r.dispatchedSolan || 0);
      acc.dispatchedNahan += (r.dispatchedNahan || 0);
      acc.dispatchedRampur += (r.dispatchedRampur || 0);
      acc.dispatchedRohru += (r.dispatchedRohru || 0);

      acc.inwardSolan += (r.inwardSolan || 0);
      acc.inwardNahan += (r.inwardNahan || 0);
      acc.inwardRampur += (r.inwardRampur || 0);
      acc.inwardRohru += (r.inwardRohru || 0);

      acc.mhrovSolan += (r.mhrovSolan || 0);
      acc.mhrovNahan += (r.mhrovNahan || 0);
      acc.mhrovRampur += (r.mhrovRampur || 0);
      acc.mhrovRohru += (r.mhrovRohru || 0);

      acc.minSolan += (r.minSolan || 0);
      acc.minNahan += (r.minNahan || 0);
      acc.minRampur += (r.minRampur || 0);
      acc.minRohru += (r.minRohru || 0);

      acc.imcSolan += (r.imcSolan || 0);
      acc.imcNahan += (r.imcNahan || 0);
      acc.imcRampur += (r.imcRampur || 0);
      acc.imcRohru += (r.imcRohru || 0);

      acc.supSolan += (r.supplyBilledSolan || 0);
      acc.supNahan += (r.supplyBilledNahan || 0);
      acc.supRampur += (r.supplyBilledRampur || 0);
      acc.supRohru += (r.supplyBilledRohru || 0);

      acc.erecSolan += (r.erectionBilledSolan || 0);
      acc.erecNahan += (r.erectionBilledNahan || 0);
      acc.erecRampur += (r.erectionBilledRampur || 0);
      acc.erecRohru += (r.erectionBilledRohru || 0);

      acc.wipConsSolan += (r.wipConsumedSolan || 0);
      acc.wipConsNahan += (r.wipConsumedNahan || 0);
      acc.wipConsRampur += (r.wipConsumedRampur || 0);
      acc.wipConsRohru += (r.wipConsumedRohru || 0);

      acc.wipReqSolan += (r.wipRequiredSolan || 0);
      acc.wipReqNahan += (r.wipRequiredNahan || 0);
      acc.wipReqRampur += (r.wipRequiredRampur || 0);
      acc.wipReqRohru += (r.wipRequiredRohru || 0);

      acc.balDiLoa += (r.balDiLoa || 0);
      acc.balDiBom += (r.balDiBom || 0);
      acc.balMrn += (r.balMrn || 0);
      acc.balImc += (r.balImc || 0);
      acc.balSupplyBill += (r.balSupplyBill || 0);
      acc.balErectionBill += (r.balErectionBill || 0);

      ['solan', 'nahan', 'rampur', 'rohru'].forEach(c => {
        const b = r.allBalances ? r.allBalances[c] : (r.balances || {});
        acc.balTotals[c].diVsLoa += (b.diVsLoa || 0);
        acc.balTotals[c].diVsBom += (b.diVsBom || 0);
        acc.balTotals[c].mrn += (b.mrn || 0);
        acc.balTotals[c].imc += (b.imc || 0);
        acc.balTotals[c].supplyBill += (b.supplyBill || 0);
        acc.balTotals[c].erectionBill += (b.erectionBill || 0);
      });

      return acc;
    }, {
      solanLoa: 0, solanBom: 0, nahanLoa: 0, nahanBom: 0, rampurLoa: 0, rampurBom: 0, rohruLoa: 0, rohruBom: 0,
      dispatchedSolan: 0, dispatchedNahan: 0, dispatchedRampur: 0, dispatchedRohru: 0,
      inwardSolan: 0, inwardNahan: 0, inwardRampur: 0, inwardRohru: 0,
      mhrovSolan: 0, mhrovNahan: 0, mhrovRampur: 0, mhrovRohru: 0,
      minSolan: 0, minNahan: 0, minRampur: 0, minRohru: 0,
      imcSolan: 0, imcNahan: 0, imcRampur: 0, imcRohru: 0,
      supSolan: 0, supNahan: 0, supRampur: 0, supRohru: 0,
      erecSolan: 0, erecNahan: 0, erecRampur: 0, erecRohru: 0,
      wipConsSolan: 0, wipConsNahan: 0, wipConsRampur: 0, wipConsRohru: 0,
      wipReqSolan: 0, wipReqNahan: 0, wipReqRampur: 0, wipReqRohru: 0,
      balDiLoa: 0, balDiBom: 0, balMrn: 0, balImc: 0, balSupplyBill: 0, balErectionBill: 0,
      balTotals: {
        solan: { diVsLoa: 0, diVsBom: 0, mrn: 0, imc: 0, supplyBill: 0, erectionBill: 0 },
        nahan: { diVsLoa: 0, diVsBom: 0, mrn: 0, imc: 0, supplyBill: 0, erectionBill: 0 },
        rampur: { diVsLoa: 0, diVsBom: 0, mrn: 0, imc: 0, supplyBill: 0, erectionBill: 0 },
        rohru: { diVsLoa: 0, diVsBom: 0, mrn: 0, imc: 0, supplyBill: 0, erectionBill: 0 }
      }
    });
  }, [data, selectedItems]);

  
  const handleExportPDF = () => {
    if (data.length === 0) return alert('No data to export');

    // Create a very wide PDF to accommodate all 68+ columns (Width: 2000mm, Height: A4 297mm)
    const doc = new jsPDF({ orientation: 'landscape', format: [2000, 297] });
    
    doc.setFontSize(20);
    doc.text(`Item Summary Report (Multi-Circle LOA / BOM Matrix)`, 14, 20);
    doc.setFontSize(12);
    doc.text(`Generated on: ${new Date().toLocaleDateString()}`, 14, 30);
    
    // We will build the headers dynamically based on what is shown in CSV
    const headers = [
      'Sr. No.', 'Temp Code', 'Item Name', 'Package', 'Circle',
      'Solan LOA Qty', 'Solan BOM Qty', 'Nahan LOA Qty', 'Nahan BOM Qty', 'Rampur LOA Qty', 'Rampur BOM Qty', 'Rohru LOA Qty', 'Rohru BOM Qty',
      'Total Dispatched Solan', 'Total Dispatched Nahan', 'Total Dispatched Rampur', 'Total Dispatched Rohru',
      'Total Inward (IR) Solan', 'Total Inward (IR) Nahan', 'Total Inward (IR) Rampur', 'Total Inward (IR) Rohru',
      'Total MRHOV Solan', 'Total MRHOV Nahan', 'Total MRHOV Rampur', 'Total MRHOV Rohru',
      'Total MIN/Issue Solan', 'Total MIN/Issue Nahan', 'Total MIN/Issue Rampur', 'Total MIN/Issue Rohru',
      'Total JMC Solan', 'Total JMC Nahan', 'Total JMC Rampur', 'Total JMC Rohru',
      'Total Supply Billed Solan', 'Total Supply Billed Nahan', 'Total Supply Billed Rampur', 'Total Supply Billed Rohru',
      'Total Erection Billed Solan', 'Total Erection Billed Nahan', 'Total Erection Billed Rampur', 'Total Erection Billed Rohru',
      'Total WIP Consumed Solan', 'Total WIP Consumed Nahan', 'Total WIP Consumed Rampur', 'Total WIP Consumed Rohru',
      'Total WIP Required Solan', 'Total WIP Required Nahan', 'Total WIP Required Rampur', 'Total WIP Required Rohru',
      ...['SOLAN', 'NAHAN', 'RAMPUR', 'ROHRU'].flatMap(c => [
        `Bal for DI (${c})`, `Bal for Dispatch (${c})`,
        `Bal for IR (${c})`, `Bal for MRHOv (${c})`, `Bal for JMC (${c})`,
        `Bal for Supply (${c})`, `Bal for Erection (${c})`
      ])
    ];

    const rows = data.map((r, i) => {
      const cv = (val: any) => (val != null ? Math.round(val).toLocaleString('en-IN') : '0');

      return [
        r.srNo || (i + 1),
        r.tempCode || '-',
        r.itemName || '-',
        r.package || '-',
        r.circle || '-',
        cv(r.solanLoaQty), cv(r.solanBomQty), cv(r.nahanLoaQty), cv(r.nahanBomQty), cv(r.rampurLoaQty), cv(r.rampurBomQty), cv(r.rohruLoaQty), cv(r.rohruBomQty),
        cv(r.dispatchedSolan), cv(r.dispatchedNahan), cv(r.dispatchedRampur), cv(r.dispatchedRohru),
        cv(r.inwardSolan), cv(r.inwardNahan), cv(r.inwardRampur), cv(r.inwardRohru),
        cv(r.mhrovSolan), cv(r.mhrovNahan), cv(r.mhrovRampur), cv(r.mhrovRohru),
        cv(r.minSolan), cv(r.minNahan), cv(r.minRampur), cv(r.minRohru),
        cv(r.imcSolan), cv(r.imcNahan), cv(r.imcRampur), cv(r.imcRohru),
        cv(r.supplyBilledSolan), cv(r.supplyBilledNahan), cv(r.supplyBilledRampur), cv(r.supplyBilledRohru),
        cv(r.erectionBilledSolan), cv(r.erectionBilledNahan), cv(r.erectionBilledRampur), cv(r.erectionBilledRohru),
        cv(r.wipConsumedSolan), cv(r.wipConsumedNahan), cv(r.wipConsumedRampur), cv(r.wipConsumedRohru),
        cv(r.wipRequiredSolan), cv(r.wipRequiredNahan), cv(r.wipRequiredRampur), cv(r.wipRequiredRohru),
        ...['solan', 'nahan', 'rampur', 'rohru'].flatMap(c => {
          const b = r.allBalances ? r.allBalances[c] : (r.balances || {});
          return [
            b.diVsLoa != null ? Math.round(b.diVsLoa).toLocaleString('en-IN') : '-', 
            b.diVsBom != null ? Math.round(b.diVsBom).toLocaleString('en-IN') : '-', 
            b.mrn != null ? Math.round(b.mrn).toLocaleString('en-IN') : '-', 
            b.mhrov != null ? Math.round(b.mhrov).toLocaleString('en-IN') : '-', 
            b.imc != null ? Math.round(b.imc).toLocaleString('en-IN') : '-', 
            b.supplyBill != null ? Math.round(b.supplyBill).toLocaleString('en-IN') : '-', 
            b.erectionBill != null ? Math.round(b.erectionBill).toLocaleString('en-IN') : '-'
          ];
        })
      ];
    });

    autoTable(doc, {
      startY: 40,
      head: [headers],
      body: rows,
      styles: { fontSize: 7, cellPadding: 1, overflow: 'linebreak' },
      headStyles: { fillColor: [79, 70, 229], textColor: [255, 255, 255], fontStyle: 'bold', halign: 'center' },
      columnStyles: {
        3: { cellWidth: 50 } // Item name slightly wider
      },
      theme: 'grid'
    });

    doc.save(`Item_Summary_Matrix_${debouncedFilters.targetCircle}_${new Date().toISOString().slice(0,10)}.pdf`);
  };


  const handleExportCSV = () => {
    if (data.length === 0) return;

    const headers = [
      'Sr. No.', 'Temp Code', 'Item Name', 'Package', 'Circle',
      'Solan LOA Qty', 'Solan BOM Qty', 'Nahan LOA Qty', 'Nahan BOM Qty', 'Rampur LOA Qty', 'Rampur BOM Qty', 'Rohru LOA Qty', 'Rohru BOM Qty',
      'Total Dispatched Solan', 'Total Dispatched Nahan', 'Total Dispatched Rampur', 'Total Dispatched Rohru',
      'Total Inward (IR) Solan', 'Total Inward (IR) Nahan', 'Total Inward (IR) Rampur', 'Total Inward (IR) Rohru',
      'Total MRHOV Solan', 'Total MRHOV Nahan', 'Total MRHOV Rampur', 'Total MRHOV Rohru',
      'Total MIN/Issue Solan', 'Total MIN/Issue Nahan', 'Total MIN/Issue Rampur', 'Total MIN/Issue Rohru',
      'Total JMC Solan', 'Total JMC Nahan', 'Total JMC Rampur', 'Total JMC Rohru',
      'Total Supply Billed Solan', 'Total Supply Billed Nahan', 'Total Supply Billed Rampur', 'Total Supply Billed Rohru',
      'Total Erection Billed Solan', 'Total Erection Billed Nahan', 'Total Erection Billed Rampur', 'Total Erection Billed Rohru',
      'Total WIP Consumed Solan', 'Total WIP Consumed Nahan', 'Total WIP Consumed Rampur', 'Total WIP Consumed Rohru',
      'Total WIP Required Solan', 'Total WIP Required Nahan', 'Total WIP Required Rampur', 'Total WIP Required Rohru',
      ...['SOLAN', 'NAHAN', 'RAMPUR', 'ROHRU'].flatMap(c => [
        `Bal for DI against ${c} LOA`, `Bal for Dispatch against ${c} LOA`,
        `Bal for IR-${c}`, `Bal for MRHOv-${c}`, `Bal for JMC-${c}`,
        `Bal for Supply Bill-${c}`, `Bal for Erection Bill-${c}`
      ])
    ];

    const rows = data.map(r => {
      const cv = (val: any) => (val != null ? Math.round(val) : 0);

      return [
        r.srNo, `"${r.tempCode || ''}"`, `"${(r.itemName || '').replace(/"/g, '""')}"`, `"${r.package || ''}"`, `"${r.circle || ''}"`,
        cv(r.solanLoaQty), cv(r.solanBomQty), cv(r.nahanLoaQty), cv(r.nahanBomQty), cv(r.rampurLoaQty), cv(r.rampurBomQty), cv(r.rohruLoaQty), cv(r.rohruBomQty),
        cv(r.dispatchedSolan), cv(r.dispatchedNahan), cv(r.dispatchedRampur), cv(r.dispatchedRohru),
        cv(r.inwardSolan), cv(r.inwardNahan), cv(r.inwardRampur), cv(r.inwardRohru),
        cv(r.mhrovSolan), cv(r.mhrovNahan), cv(r.mhrovRampur), cv(r.mhrovRohru),
        cv(r.minSolan), cv(r.minNahan), cv(r.minRampur), cv(r.minRohru),
        cv(r.imcSolan), cv(r.imcNahan), cv(r.imcRampur), cv(r.imcRohru),
        cv(r.supplyBilledSolan), cv(r.supplyBilledNahan), cv(r.supplyBilledRampur), cv(r.supplyBilledRohru),
        cv(r.erectionBilledSolan), cv(r.erectionBilledNahan), cv(r.erectionBilledRampur), cv(r.erectionBilledRohru),
        cv(r.wipConsumedSolan), cv(r.wipConsumedNahan), cv(r.wipConsumedRampur), cv(r.wipConsumedRohru),
        cv(r.wipRequiredSolan), cv(r.wipRequiredNahan), cv(r.wipRequiredRampur), cv(r.wipRequiredRohru),
        ...['solan', 'nahan', 'rampur', 'rohru'].flatMap(c => {
          const b = r.allBalances ? r.allBalances[c] : (r.balances || {});
          return [
            b.diVsLoa != null ? String(Math.round(b.diVsLoa)) : '0', 
            b.diVsBom != null ? String(Math.round(b.diVsBom)) : '0', 
            b.mrn != null ? String(Math.round(b.mrn)) : '0', 
            b.mhrov != null ? String(Math.round(b.mhrov)) : '0', 
            b.imc != null ? String(Math.round(b.imc)) : '0', 
            b.supplyBill != null ? String(Math.round(b.supplyBill)) : '0', 
            b.erectionBill != null ? String(Math.round(b.erectionBill)) : '0'
          ];
        })
      ].join(',');
    });

    const csvContent = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.setAttribute('download', `Item_Summary_Matrix_${debouncedFilters.targetCircle}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="p-4 md:p-6 space-y-6 max-w-[100vw] overflow-x-hidden bg-slate-50 min-h-screen">
      {/* Header Title & Export */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center bg-white p-4 rounded-xl shadow-sm border border-slate-200 gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-800 flex items-center gap-2">
            <span className="p-2 bg-indigo-50 text-indigo-600 rounded-lg text-lg">📊</span>
            Item Summary Report (Multi-Circle LOA / BOM Matrix)
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Complete multi-circle breakdown of LOA, BOM, DI, MRHOV, MIN, JMC, Billed & Balances across Solan, Nahan, Rampur & Rohru
          </p>
        </div>
        
        <div className="flex items-center gap-2">
          <button
            onClick={handleExportPDF}
            className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium transition-all shadow-sm flex items-center gap-2"
          >
            <span>📄</span> Export to PDF
          </button>
          <button
          onClick={handleExportCSV}
          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-sm font-medium transition-all shadow-sm flex items-center gap-2"
        >
          <span>📥</span> Export to CSV
          </button>
        </div>
      </div>

      {/* Enterprise ERP KPI Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3">
        <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Items</div>
          <div className="text-lg font-extrabold text-slate-900 mt-0.5">
            {loading ? <div className="h-7 w-16 bg-slate-200 animate-pulse rounded"></div> : totalItems}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">Master Temp Codes</div>
        </div>

        <div className="bg-amber-50/50 p-3 rounded-xl border border-amber-200/80 shadow-sm">
          <div className="text-[11px] font-semibold text-amber-800 uppercase tracking-wider">Total LOA Qty</div>
          <div className="text-lg font-extrabold text-amber-950 mt-0.5 font-mono">
            {loading ? <div className="h-7 w-20 bg-amber-200/50 animate-pulse rounded"></div> : (totals.solanLoa + totals.nahanLoa + totals.rampurLoa + totals.rohruLoa).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          </div>
          <div className="text-[10px] text-amber-700 mt-0.5">All 4 Circles Sum</div>
        </div>

        <div className="bg-blue-50/50 p-3 rounded-xl border border-blue-200/80 shadow-sm">
          <div className="text-[11px] font-semibold text-blue-800 uppercase tracking-wider">Total Dispatched</div>
          <div className="text-lg font-extrabold text-blue-950 mt-0.5 font-mono">
            {loading ? <div className="h-7 w-20 bg-blue-200/50 animate-pulse rounded"></div> : (totals.dispatchedSolan + totals.dispatchedNahan + totals.dispatchedRampur + totals.dispatchedRohru).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          </div>
          <div className="text-[10px] text-blue-700 mt-0.5">All DIs</div>
        </div>

        <div className="bg-emerald-50/50 p-3 rounded-xl border border-emerald-200/80 shadow-sm">
          <div className="text-[11px] font-semibold text-emerald-800 uppercase tracking-wider">Total Inward (IR)</div>
          <div className="text-lg font-extrabold text-emerald-950 mt-0.5 font-mono">
            {loading ? <div className="h-7 w-20 bg-emerald-200/50 animate-pulse rounded"></div> : (totals.inwardSolan + totals.inwardNahan + totals.inwardRampur + totals.inwardRohru).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          </div>
          <div className="text-[10px] text-emerald-700 mt-0.5">Received Store Stock</div>
        </div>

        <div className="bg-cyan-50/50 p-3 rounded-xl border border-cyan-200/80 shadow-sm">
          <div className="text-[11px] font-semibold text-cyan-800 uppercase tracking-wider">Total MRHOV</div>
          <div className="text-lg font-extrabold text-cyan-950 mt-0.5 font-mono">
            {loading ? <div className="h-7 w-20 bg-cyan-200/50 animate-pulse rounded"></div> : (totals.mhrovSolan + totals.mhrovNahan + totals.mhrovRampur + totals.mhrovRohru).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          </div>
          <div className="text-[10px] text-cyan-700 mt-0.5">Handed over to Contractor</div>
        </div>

        <div className="bg-sky-50/50 p-3 rounded-xl border border-sky-200/80 shadow-sm">
          <div className="text-[11px] font-semibold text-sky-800 uppercase tracking-wider">Total Supply Billed</div>
          <div className="text-lg font-extrabold text-sky-950 mt-0.5 font-mono">
            {loading ? <div className="h-7 w-20 bg-sky-200/50 animate-pulse rounded"></div> : (totals.supSolan + totals.supNahan + totals.supRampur + totals.supRohru).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          </div>
          <div className="text-[10px] text-sky-700 mt-0.5">Client Bills (Supply)</div>
        </div>

        <div className="bg-pink-50/50 p-3 rounded-xl border border-pink-200/80 shadow-sm">
          <div className="text-[11px] font-semibold text-pink-800 uppercase tracking-wider">Total WIP Consumed</div>
          <div className="text-lg font-extrabold text-pink-950 mt-0.5 font-mono">
            {loading ? <div className="h-7 w-20 bg-pink-200/50 animate-pulse rounded"></div> : (totals.wipConsSolan + totals.wipConsNahan + totals.wipConsRampur + totals.wipConsRohru).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          </div>
          <div className="text-[10px] text-pink-700 mt-0.5">WIP Consumed</div>
        </div>

        <div className="bg-teal-50/50 p-3 rounded-xl border border-teal-200/80 shadow-sm">
          <div className="text-[11px] font-semibold text-teal-800 uppercase tracking-wider">Total WIP Required</div>
          <div className="text-lg font-extrabold text-teal-950 mt-0.5 font-mono">
            {loading ? <div className="h-7 w-20 bg-teal-200/50 animate-pulse rounded"></div> : (totals.wipReqSolan + totals.wipReqNahan + totals.wipReqRampur + totals.wipReqRohru).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          </div>
          <div className="text-[10px] text-teal-700 mt-0.5">WIP Required</div>
        </div>
      </div>

      {/* Control Filters Bar (Matching Excel Header Controls) */}
      <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 space-y-4">
        {/* Row 1: Choose by Package & Choose by Circle & Target Balance Circle */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 pb-3 border-b border-slate-100">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Choose by Package</label>
            <Select
              isMulti
              options={[
                { value: 'Package 1(S/N)', label: 'Package 1(S/N) / OPE' },
                { value: 'Package 2(R/R)', label: 'Package 2(R/R) / E/W' }
              ]}
              value={(filters.packageFilter ? filters.packageFilter.split(',') : []).map(v => ({ value: v, label: v }))}
              onChange={(selected) => {
                const val = selected ? selected.map((s: any) => s.value).join(',') : '';
                setFilters(prev => ({
                  ...prev,
                  packageFilter: val,
                  page: '1',
                  circleFilter: '',
                  targetCircle: 'ALL'
                }));
              }}
              className="text-xs font-medium"
              placeholder="All Packages"
              styles={{ menu: base => ({ ...base, zIndex: 9999 }) }}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Choose Circle Filter</label>
            <Select
              isMulti
              options={circleOptions}
              value={(filters.circleFilter ? filters.circleFilter.split(',') : []).map(v => ({ value: v, label: v }))}
              onChange={(selected) => {
                const val = selected ? selected.map((s: any) => s.value).join(',') : '';
                setFilters(prev => ({
                  ...prev,
                  circleFilter: val,
                  page: '1'
                }));
              }}
              className="text-xs font-medium"
              placeholder="All Circles"
              styles={{ menu: base => ({ ...base, zIndex: 9999 }) }}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Target Balance Circle</label>
            <Select
              isMulti
              options={targetCircleOptions}
              value={(filters.targetCircle ? filters.targetCircle.split(',') : []).map(v => {
                const opt = targetCircleOptions.find(o => o.value === v);
                return opt ? opt : { value: v, label: v };
              })}
              onChange={(selected) => {
                const val = selected && selected.length > 0 ? selected.map((s: any) => s.value).join(',') : 'ALL';
                setFilters(prev => ({
                  ...prev,
                  targetCircle: val,
                  page: '1'
                }));
              }}
              className="text-xs font-medium"
              placeholder="Target Circle"
              styles={{ menu: base => ({ ...base, zIndex: 9999 }) }}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Search Items</label>
            <input
              type="text"
              placeholder="Temp Code, Name, SKU..."
              value={filters.search || ''}
              onChange={e => { 
                const val = e.target.value;
                setFilters(prev => ({
                  ...prev,
                  search: val,
                  page: '1'
                }));
              }}
              className="w-full text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus:ring-2 focus:ring-indigo-500 font-medium"
            />
          </div>
        </div>

        {/* Row 2: Choose by Tick options (Module Columns Visibility) */}
        <div className="flex flex-wrap items-center gap-6 text-xs font-semibold text-slate-700">
          <span className="text-slate-400 font-bold uppercase tracking-wider text-[10px]">Choose by Tick options:</span>
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-indigo-600">
            <input type="checkbox" checked={showDi} onChange={e => setShowDi(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
            DI (Dispatch)
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-indigo-600">
            <input type="checkbox" checked={showMhrov} onChange={e => setShowMhrov(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
            MRHOV
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-indigo-600">
            <input type="checkbox" checked={showMrn} onChange={e => setShowMrn(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
            Inward (IR)
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-indigo-600">
            <input type="checkbox" checked={showImc} onChange={e => setShowImc(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
            MIN & JMC Work
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-indigo-600">
            <input type="checkbox" checked={showSupplyBill} onChange={e => setShowSupplyBill(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
            Supply Bill / RA
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-indigo-600">
            <input type="checkbox" checked={showErectionBill} onChange={e => setShowErectionBill(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
            Erection Bill / RA
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-indigo-600">
            <input type="checkbox" checked={showContractorBill} onChange={e => setShowContractorBill(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
            Contractor Bill
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-indigo-600">
            <input type="checkbox" checked={showWipConsumed} onChange={e => setShowWipConsumed(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
            WIP Consumed
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-indigo-600">
            <input type="checkbox" checked={showWipRequired} onChange={e => setShowWipRequired(e.target.checked)} className="rounded text-indigo-600 focus:ring-indigo-500" />
            WIP Required
          </label>
        </div>
      </div>

      {/* Main Multi-Header Spreadsheet Table */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-500 font-medium animate-pulse">
            Loading item matrix summary report...
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[70vh]">
            <table className="w-full text-left border-separate border-spacing-0 text-[11px]">
              <thead>
                <tr className="bg-slate-50 text-slate-600 font-semibold sticky top-0 z-30">
                  <th className="p-2 text-center bg-slate-100 sticky left-0 top-0 z-40 w-[40px] min-w-[40px] max-w-[40px] border-b border-r border-slate-200">
                    <input 
                      type="checkbox"
                      checked={data.length > 0 && selectedItems.size === data.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedItems(new Set(data.map((r, i) => r.tempCode || String(i))));
                        } else {
                          setSelectedItems(new Set());
                        }
                      }}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-3.5 h-3.5 cursor-pointer"
                    />
                  </th>
                  <th className="p-2 text-center bg-slate-100 sticky left-[40px] top-0 z-40 w-[55px] min-w-[55px] max-w-[55px] border-b border-r border-slate-200">Sr. No.</th>
                  <th className="p-2 bg-slate-100 sticky left-[95px] top-0 z-40 w-[80px] min-w-[80px] max-w-[80px] border-b border-r border-slate-200">Temp Code</th>
                  <th className="p-2 bg-slate-100 sticky left-[175px] top-0 z-40 w-[220px] min-w-[220px] max-w-[220px] border-b border-r border-slate-200">Item Name</th>
                  <th className="p-2 bg-slate-100 sticky left-[395px] top-0 z-40 w-[115px] min-w-[115px] max-w-[115px] border-b border-r border-slate-200">Package</th>
                  <th className="p-2 bg-slate-100 sticky left-[510px] top-0 z-40 w-[85px] min-w-[85px] max-w-[85px] border-b border-r border-slate-200">Circle</th>

                  <th className="p-2 bg-amber-100 text-right font-bold text-amber-900 sticky left-[595px] top-0 z-40 w-[95px] min-w-[95px] max-w-[95px] border-b border-r border-slate-200">LOA Quantity</th>
                  <th className="p-2 bg-amber-100 text-right font-bold text-amber-900 sticky left-[690px] top-0 z-40 w-[95px] min-w-[95px] max-w-[95px] border-b border-r-2 border-r-amber-400 shadow-[4px_0_8px_-2px_rgba(0,0,0,0.12)]">BOM Quantity</th>
                  
                  {showDi && <th className="p-2 min-w-[100px] bg-blue-50 text-right font-bold text-blue-900 border-b border-r border-slate-200">Total DI Done</th>}
                  {showDi && <th className="p-2 min-w-[100px] bg-orange-50 text-right font-bold text-orange-900 border-b border-r border-slate-200">Bal for DI against LOA</th>}
                  {showDi && <th className="p-2 min-w-[100px] bg-orange-50 text-right font-bold text-orange-900 border-b border-r border-slate-200">Bal for Dispatch against BOM</th>}
                  
                  {showMrn && <th className="p-2 min-w-[100px] bg-emerald-50 text-right font-bold text-emerald-900 border-b border-r border-slate-200">Total PI Done (IR)</th>}
                  {showMrn && <th className="p-2 min-w-[100px] bg-emerald-50 text-right font-bold text-emerald-900 border-b border-r border-slate-200">Invoice Qty</th>}
                  {showMrn && <th className="p-2 min-w-[100px] bg-orange-50 text-right font-bold text-orange-900 border-b border-r border-slate-200">Bal for IR</th>}
                  
                  {showMhrov && <th className="p-2 min-w-[100px] bg-cyan-50 text-right font-bold text-cyan-900 border-b border-r border-slate-200">Total MRHOV Done</th>}
                  {showMhrov && <th className="p-2 min-w-[100px] bg-orange-50 text-right font-bold text-orange-900 border-b border-r border-slate-200">Bal for MRHOV</th>}
                  
                  {showImc && <th className="p-2 min-w-[100px] bg-fuchsia-50 text-right font-bold text-fuchsia-900 border-b border-r border-slate-200">Total JMC Done</th>}
                  {showImc && <th className="p-2 min-w-[100px] bg-orange-50 text-right font-bold text-orange-900 border-b border-r border-slate-200">Bal for JMC</th>}
                  
                  {showSupplyBill && <th className="p-2 min-w-[95px] bg-indigo-50 text-right font-bold text-indigo-900 border-b border-r border-slate-200">Supply Bill 60%</th>}
                  {showSupplyBill && <th className="p-2 min-w-[105px] bg-emerald-50 text-right font-bold text-emerald-900 border-b border-r border-slate-200">Supply 60% (₹)</th>}
                  {showSupplyBill && <th className="p-2 min-w-[95px] bg-indigo-50 text-right font-bold text-indigo-900 border-b border-r border-slate-200">Supply Bill 30%</th>}
                  {showSupplyBill && <th className="p-2 min-w-[105px] bg-emerald-50 text-right font-bold text-emerald-900 border-b border-r border-slate-200">Supply 30% (₹)</th>}
                  {showSupplyBill && <th className="p-2 min-w-[95px] bg-indigo-50 text-right font-bold text-indigo-900 border-b border-r border-slate-200">Supply Bill 10%</th>}
                  {showSupplyBill && <th className="p-2 min-w-[105px] bg-emerald-50 text-right font-bold text-emerald-900 border-b border-r border-slate-200">Supply 10% (₹)</th>}
                  {showSupplyBill && <th className="p-2 min-w-[100px] bg-indigo-100/50 text-right font-bold text-indigo-950 border-b border-r border-slate-200">Supply Cumulative</th>}
                  {showSupplyBill && <th className="p-2 min-w-[115px] bg-emerald-100/50 text-right font-bold text-emerald-950 border-b border-r border-slate-200">Total Supply (₹)</th>}
                  {showSupplyBill && <th className="p-2 min-w-[100px] bg-orange-50 text-right font-bold text-orange-900 border-b border-r border-slate-200">Bal for Supply Bill</th>}
                  
                  {showErectionBill && <th className="p-2 min-w-[95px] bg-violet-50 text-right font-bold text-violet-900 border-b border-r border-slate-200">Erection Bill 90%</th>}
                  {showErectionBill && <th className="p-2 min-w-[105px] bg-emerald-50 text-right font-bold text-emerald-900 border-b border-r border-slate-200">Erection 90% (₹)</th>}
                  {showErectionBill && <th className="p-2 min-w-[95px] bg-violet-50 text-right font-bold text-violet-900 border-b border-r border-slate-200">Erection Bill 10%</th>}
                  {showErectionBill && <th className="p-2 min-w-[105px] bg-emerald-50 text-right font-bold text-emerald-900 border-b border-r border-slate-200">Erection 10% (₹)</th>}
                  {showErectionBill && <th className="p-2 min-w-[100px] bg-violet-100/50 text-right font-bold text-violet-950 border-b border-r border-slate-200">Erection Cumulative</th>}
                  {showErectionBill && <th className="p-2 min-w-[115px] bg-emerald-100/50 text-right font-bold text-emerald-950 border-b border-r border-slate-200">Total Erection (₹)</th>}
                  {showErectionBill && <th className="p-2 min-w-[100px] bg-orange-50 text-right font-bold text-orange-900 border-b border-r border-slate-200">Bal for Erection Bill</th>}

                  {showContractorBill && <th className="p-2 min-w-[100px] bg-purple-50 text-right font-bold text-purple-900 border-b border-r border-slate-200">Contractor Bill (Qty)</th>}
                  {showContractorBill && <th className="p-2 min-w-[115px] bg-emerald-50 text-right font-bold text-emerald-900 border-b border-r border-slate-200">Contractor Bill (₹)</th>}

                  {showWipConsumed && <th className="p-2 min-w-[100px] bg-pink-50 text-right font-bold text-pink-900 border-b border-r border-slate-200">WIP Consumed</th>}
                  {showWipRequired && <th className="p-2 min-w-[100px] bg-teal-50 text-right font-bold text-teal-900 border-b border-r border-slate-200">WIP Required</th>}
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-200 font-mono text-[11px]">
                {data.length === 0 ? (
                  <tr>
                    <td colSpan={35} className="p-8 text-center text-slate-400 font-sans bg-white border-b border-slate-200">
                      No summary items found matching selected filters.
                    </td>
                  </tr>
                ) : (
                  data.map((r, idx) => {
                    const c = String(r.circle || '').toLowerCase();
                    
                    // Compute dynamic values based on the item's circle
                    const loaQty = (r.solanLoaQty || 0) + (r.nahanLoaQty || 0) + (r.rampurLoaQty || 0) + (r.rohruLoaQty || 0);
                    const bomQty = (r.solanBomQty || 0) + (r.nahanBomQty || 0) + (r.rampurBomQty || 0) + (r.rohruBomQty || 0);
                    
                    const diQty = (r.dispatchedSolan || 0) + (r.dispatchedNahan || 0) + (r.dispatchedRampur || 0) + (r.dispatchedRohru || 0);
                    
                    const piQty = (r.inwardSolan || 0) + (r.inwardNahan || 0) + (r.inwardRampur || 0) + (r.inwardRohru || 0);
                    
                    const mhrovQty = (r.mhrovSolan || 0) + (r.mhrovNahan || 0) + (r.mhrovRampur || 0) + (r.mhrovRohru || 0);
                    const jmcQty = (r.imcSolan || 0) + (r.imcNahan || 0) + (r.imcRampur || 0) + (r.imcRohru || 0);

                    // Client Supply Milestones
                    const supplyBillQty_60 = r.supplyBilled_60 ?? ((r.supplyBilledSolan_60 || 0) + (r.supplyBilledNahan_60 || 0) + (r.supplyBilledRampur_60 || 0) + (r.supplyBilledRohru_60 || 0));
                    const supplyBillAmt_60 = r.supplyBilledAmount_60 || 0;
                    const supplyBillQty_30 = r.supplyBilled_30 ?? ((r.supplyBilledSolan_30 || 0) + (r.supplyBilledNahan_30 || 0) + (r.supplyBilledRampur_30 || 0) + (r.supplyBilledRohru_30 || 0));
                    const supplyBillAmt_30 = r.supplyBilledAmount_30 || 0;
                    const supplyBillQty_10 = r.supplyBilled_10 ?? ((r.supplyBilledSolan_10 || 0) + (r.supplyBilledNahan_10 || 0) + (r.supplyBilledRampur_10 || 0) + (r.supplyBilledRohru_10 || 0));
                    const supplyBillAmt_10 = r.supplyBilledAmount_10 || 0;

                    const supplyBillQty = (r.supplyBilledSolan || 0) + (r.supplyBilledNahan || 0) + (r.supplyBilledRampur || 0) + (r.supplyBilledRohru || 0) || (supplyBillQty_60 + supplyBillQty_30 + supplyBillQty_10);
                    const supplyBillAmt = (r.supplyBilledAmountSolan || 0) + (r.supplyBilledAmountNahan || 0) + (r.supplyBilledAmountRampur || 0) + (r.supplyBilledAmountRohru || 0)
                      || (r.supplyBilledAmount || 0)
                      || (supplyBillAmt_60 + supplyBillAmt_30 + supplyBillAmt_10)
                      || ((supplyBillQty || 0) * (r.rate || 0));

                    // Erection Milestones
                    const erectionBillQty_90 = r.erectionBilled_90 ?? ((r.erectionBilledSolan_90 || 0) + (r.erectionBilledNahan_90 || 0) + (r.erectionBilledRampur_90 || 0) + (r.erectionBilledRohru_90 || 0));
                    const erectionBillAmt_90 = r.erectionBilledAmount_90 || 0;
                    const erectionBillQty_10 = r.erectionBilled_10 ?? ((r.erectionBilledSolan_10 || 0) + (r.erectionBilledNahan_10 || 0) + (r.erectionBilledRampur_10 || 0) + (r.erectionBilledRohru_10 || 0));
                    const erectionBillAmt_10 = r.erectionBilledAmount_10 || 0;

                    const erectionBillQty = (r.erectionBilledSolan || 0) + (r.erectionBilledNahan || 0) + (r.erectionBilledRampur || 0) + (r.erectionBilledRohru || 0) || (erectionBillQty_90 + erectionBillQty_10);
                    const erectionBillAmt = (r.erectionBilledAmount || 0) || (erectionBillAmt_90 + erectionBillAmt_10);

                    // Contractor Bills
                    const contractorBillQty = r.contractorBilledQty || 0;
                    const contractorBillAmt = r.contractorBilledAmount || 0;
                    
                    const wipConsQty = (r.wipConsumedSolan || 0) + (r.wipConsumedNahan || 0) + (r.wipConsumedRampur || 0) + (r.wipConsumedRohru || 0);
                    const wipReqQty = (r.wipRequiredSolan || 0) + (r.wipRequiredNahan || 0) + (r.wipRequiredRampur || 0) + (r.wipRequiredRohru || 0);

                    const bal = r.balances || {};

                    const fmtQty = (v: any) => (v ? Math.round(v).toLocaleString('en-IN') : '-');
                    const fmtBal = (v: any) => (v != null ? Math.round(v).toLocaleString('en-IN') : '-');
                    const fmtAmt = (v: any) => (v ? `₹${Math.round(v).toLocaleString('en-IN')}` : '-');

                    return (
                      <tr key={idx} className="hover:bg-slate-50 group">
                        <td className="p-2 border-b border-r border-slate-200 bg-white group-hover:bg-slate-50 sticky left-0 z-20 text-center w-[40px] min-w-[40px] max-w-[40px]">
                          <input 
                            type="checkbox" 
                            checked={selectedItems.has(r.tempCode || String(idx))}
                            onChange={(e) => {
                              const newSet = new Set(selectedItems);
                              if (e.target.checked) newSet.add(r.tempCode || String(idx));
                              else newSet.delete(r.tempCode || String(idx));
                              setSelectedItems(newSet);
                            }}
                            className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-3 h-3 cursor-pointer"
                          />
                        </td>
                        <td className="p-2 text-center text-slate-500 border-b border-r border-slate-200 bg-white group-hover:bg-slate-50 sticky left-[40px] z-20 w-[55px] min-w-[55px] max-w-[55px]">{r.loaSerialNo || (idx + 1 + (Number(filters.page || 1) - 1) * Number(filters.limit || 50))}</td>
                        <td className="p-2 text-slate-700 border-b border-r border-slate-200 bg-white group-hover:bg-slate-50 sticky left-[95px] z-20 w-[80px] min-w-[80px] max-w-[80px]">{r.tempCode}</td>
                        <td className="p-2 font-medium text-slate-900 border-b border-r border-slate-200 bg-white group-hover:bg-slate-50 sticky left-[175px] z-20 w-[220px] min-w-[220px] max-w-[220px] truncate" title={r.itemName || r.name}>{r.itemName || r.name}</td>
                        <td className="p-2 text-slate-700 border-b border-r border-slate-200 bg-white group-hover:bg-slate-50 sticky left-[395px] z-20 w-[115px] min-w-[115px] max-w-[115px]">{r.package}</td>
                        <td className="p-2 text-slate-700 border-b border-r border-slate-200 bg-white group-hover:bg-slate-50 sticky left-[510px] z-20 w-[85px] min-w-[85px] max-w-[85px]">{r.circle}</td>

                        <td className="p-2 text-right text-amber-900 font-medium bg-[#fffdf5] group-hover:bg-[#fef3c7] border-b border-r border-slate-200 sticky left-[595px] z-20 w-[95px] min-w-[95px] max-w-[95px]">{fmtQty(loaQty)}</td>
                        <td className="p-2 text-right text-amber-900 font-medium bg-[#fffdf5] group-hover:bg-[#fef3c7] border-b border-r-2 border-r-amber-400 shadow-[4px_0_8px_-2px_rgba(0,0,0,0.12)] sticky left-[690px] z-20 w-[95px] min-w-[95px] max-w-[95px]">{fmtQty(bomQty)}</td>

                        {showDi && <td className="p-2 text-right text-blue-900 font-medium bg-blue-50/20 border-b border-r border-slate-200">{fmtQty(diQty)}</td>}
                        {showDi && <td className="p-2 text-right text-orange-900 font-medium bg-orange-50/20 border-b border-r border-slate-200">{fmtBal(bal?.diVsLoa)}</td>}
                        {showDi && <td className="p-2 text-right text-orange-900 font-medium bg-orange-50/20 border-b border-r border-slate-200">{fmtBal(bal?.diVsBom)}</td>}
                        
                        {showMrn && <td className="p-2 text-right text-emerald-900 font-medium bg-emerald-50/20 border-b border-r border-slate-200">{fmtQty(piQty)}</td>}
                        {showMrn && <td className="p-2 text-right text-emerald-900 font-medium bg-emerald-50/20 border-b border-r border-slate-200">{fmtQty(r.invQty || 0)}</td>}
                        {showMrn && <td className="p-2 text-right text-orange-900 font-medium bg-orange-50/20 border-b border-r border-slate-200">{fmtBal(bal?.mrn)}</td>}
                        
                        {showMhrov && <td className="p-2 text-right text-cyan-900 font-medium bg-cyan-50/20 border-b border-r border-slate-200">{fmtQty(mhrovQty)}</td>}
                        {showMhrov && <td className="p-2 text-right text-orange-900 font-medium bg-orange-50/20 border-b border-r border-slate-200">{fmtBal(bal?.mhrov)}</td>}
                        
                        {showImc && <td className="p-2 text-right text-fuchsia-900 font-medium bg-fuchsia-50/20 border-b border-r border-slate-200">{fmtQty(jmcQty)}</td>}
                        {showImc && <td className="p-2 text-right text-orange-900 font-medium bg-orange-50/20 border-b border-r border-slate-200">{fmtBal(bal?.imc)}</td>}
                        
                        {showSupplyBill && <td className="p-2 text-right text-indigo-900 font-medium bg-indigo-50/20 border-b border-r border-slate-200">{fmtQty(supplyBillQty_60)}</td>}
                        {showSupplyBill && <td className="p-2 text-right text-emerald-900 font-medium bg-emerald-50/20 border-b border-r border-slate-200">{fmtAmt(supplyBillAmt_60)}</td>}
                        {showSupplyBill && <td className="p-2 text-right text-indigo-900 font-medium bg-indigo-50/20 border-b border-r border-slate-200">{fmtQty(supplyBillQty_30)}</td>}
                        {showSupplyBill && <td className="p-2 text-right text-emerald-900 font-medium bg-emerald-50/20 border-b border-r border-slate-200">{fmtAmt(supplyBillAmt_30)}</td>}
                        {showSupplyBill && <td className="p-2 text-right text-indigo-900 font-medium bg-indigo-50/20 border-b border-r border-slate-200">{fmtQty(supplyBillQty_10)}</td>}
                        {showSupplyBill && <td className="p-2 text-right text-emerald-900 font-medium bg-emerald-50/20 border-b border-r border-slate-200">{fmtAmt(supplyBillAmt_10)}</td>}
                        {showSupplyBill && <td className="p-2 text-right text-indigo-900 font-bold bg-indigo-100/30 border-b border-r border-slate-200">{fmtQty(supplyBillQty)}</td>}
                        {showSupplyBill && <td className="p-2 text-right text-emerald-900 font-bold bg-emerald-100/30 border-b border-r border-slate-200">{fmtAmt(supplyBillAmt)}</td>}
                        {showSupplyBill && <td className="p-2 text-right text-orange-900 font-medium bg-orange-50/20 border-b border-r border-slate-200">{fmtBal(bal?.supplyBill)}</td>}
                        
                        {showErectionBill && <td className="p-2 text-right text-violet-900 font-medium bg-violet-50/20 border-b border-r border-slate-200">{fmtQty(erectionBillQty_90)}</td>}
                        {showErectionBill && <td className="p-2 text-right text-emerald-900 font-medium bg-emerald-50/20 border-b border-r border-slate-200">{fmtAmt(erectionBillAmt_90)}</td>}
                        {showErectionBill && <td className="p-2 text-right text-violet-900 font-medium bg-violet-50/20 border-b border-r border-slate-200">{fmtQty(erectionBillQty_10)}</td>}
                        {showErectionBill && <td className="p-2 text-right text-emerald-900 font-medium bg-emerald-50/20 border-b border-r border-slate-200">{fmtAmt(erectionBillAmt_10)}</td>}
                        {showErectionBill && <td className="p-2 text-right text-violet-900 font-bold bg-violet-100/30 border-b border-r border-slate-200">{fmtQty(erectionBillQty)}</td>}
                        {showErectionBill && <td className="p-2 text-right text-emerald-900 font-bold bg-emerald-100/30 border-b border-r border-slate-200">{fmtAmt(erectionBillAmt)}</td>}
                        {showErectionBill && <td className="p-2 text-right text-orange-900 font-medium bg-orange-50/20 border-b border-r border-slate-200">{fmtBal(bal?.erectionBill)}</td>}

                        {showContractorBill && <td className="p-2 text-right text-purple-900 font-medium bg-purple-50/20 border-b border-r border-slate-200">{fmtQty(contractorBillQty)}</td>}
                        {showContractorBill && <td className="p-2 text-right text-emerald-900 font-bold bg-emerald-50/25 border-b border-r border-slate-200">{fmtAmt(contractorBillAmt)}</td>}

                        {showWipConsumed && <td className="p-2 text-right text-pink-900 font-medium bg-pink-50/20 border-b border-r border-slate-200">{fmtQty(wipConsQty)}</td>}
                        {showWipRequired && <td className="p-2 text-right text-teal-900 font-medium bg-teal-50/20 border-b border-r border-slate-200">{fmtQty(wipReqQty)}</td>}
                      </tr>
                    );
                  })
                )}
              </tbody>
              <tfoot className="sticky bottom-0 z-20 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.1)]">
                {!loading && data.length > 0 && (() => {
                  const fmtTotal = (v: any) => (v != null ? Math.round(v).toLocaleString('en-IN') : '0');
                  const fmtTotalAmt = (v: any) => (v ? `₹${Math.round(v).toLocaleString('en-IN')}` : '-');

                  let totalLoa = 0;
                  let totalBom = 0;
                  let totalDi = 0;
                  let totalPi = 0;
                  let totalInvQty = 0;
                  let totalMhrov = 0;
                  let totalJmc = 0;
                  
                  let totalSupply60 = 0;
                  let totalSupply60Amt = 0;
                  let totalSupply30 = 0;
                  let totalSupply30Amt = 0;
                  let totalSupply10 = 0;
                  let totalSupply10Amt = 0;
                  let totalSupplyBill = 0;
                  let totalSupplyBillAmt = 0;

                  let totalErection90 = 0;
                  let totalErection90Amt = 0;
                  let totalErection10 = 0;
                  let totalErection10Amt = 0;
                  let totalErectionBill = 0;
                  let totalErectionBillAmt = 0;

                  let totalContractorQty = 0;
                  let totalContractorAmt = 0;

                  let totalWipConsumed = 0;
                  let totalWipRequired = 0;
                  
                  let totalBalDiLoa = 0;
                  let totalBalDiBom = 0;
                  let totalBalMrn = 0;
                  let totalBalMhrov = 0;
                  let totalBalImc = 0;
                  let totalBalSupplyBill = 0;
                  let totalBalErectionBill = 0;

                  data.forEach(r => {
                    if (selectedItems.size > 0 && !selectedItems.has(r.tempCode || '')) return;
                    totalLoa += (r.solanLoaQty || r.nahanLoaQty || r.rampurLoaQty || r.rohruLoaQty || 0);
                    totalBom += (r.solanBomQty || r.nahanBomQty || r.rampurBomQty || r.rohruBomQty || 0);
                    totalDi += (r.dispatchedSolan || r.dispatchedNahan || r.dispatchedRampur || r.dispatchedRohru || r.dispatched?.solan || r.dispatched?.nahan || r.dispatched?.rampur || r.dispatched?.rohru || 0);
                    totalPi += (r.inwardSolan || r.inwardNahan || r.inwardRampur || r.inwardRohru || r.inward?.solan || r.inward?.nahan || r.inward?.rampur || r.inward?.rohru || 0);
                    totalInvQty += (r.invQty || 0);
                    totalMhrov += (r.mhrovSolan || r.mhrovNahan || r.mhrovRampur || r.mhrovRohru || r.mhrov?.solan || r.mhrov?.nahan || r.mhrov?.rampur || r.mhrov?.rohru || 0);
                    totalJmc += (r.imcSolan || r.imcNahan || r.imcRampur || r.imcRohru || r.imc?.solan || r.imc?.nahan || r.imc?.rampur || r.imc?.rohru || 0);
                    
                    const s60 = r.supplyBilled_60 ?? ((r.supplyBilledSolan_60 || 0) + (r.supplyBilledNahan_60 || 0) + (r.supplyBilledRampur_60 || 0) + (r.supplyBilledRohru_60 || 0));
                    const s60Amt = r.supplyBilledAmount_60 || 0;
                    const s30 = r.supplyBilled_30 ?? ((r.supplyBilledSolan_30 || 0) + (r.supplyBilledNahan_30 || 0) + (r.supplyBilledRampur_30 || 0) + (r.supplyBilledRohru_30 || 0));
                    const s30Amt = r.supplyBilledAmount_30 || 0;
                    const s10 = r.supplyBilled_10 ?? ((r.supplyBilledSolan_10 || 0) + (r.supplyBilledNahan_10 || 0) + (r.supplyBilledRampur_10 || 0) + (r.supplyBilledRohru_10 || 0));
                    const s10Amt = r.supplyBilledAmount_10 || 0;
                    const sCum = (r.supplyBilledSolan || 0) + (r.supplyBilledNahan || 0) + (r.supplyBilledRampur || 0) + (r.supplyBilledRohru || 0) || (s60 + s30 + s10);
                    const sAmt = (r.supplyBilledAmountSolan || 0) + (r.supplyBilledAmountNahan || 0) + (r.supplyBilledAmountRampur || 0) + (r.supplyBilledAmountRohru || 0)
                      || (r.supplyBilledAmount || 0)
                      || (s60Amt + s30Amt + s10Amt)
                      || (sCum * (r.rate || 0));

                    totalSupply60 += s60;
                    totalSupply60Amt += s60Amt;
                    totalSupply30 += s30;
                    totalSupply30Amt += s30Amt;
                    totalSupply10 += s10;
                    totalSupply10Amt += s10Amt;
                    totalSupplyBill += sCum;
                    totalSupplyBillAmt += sAmt;

                    const e90 = r.erectionBilled_90 ?? ((r.erectionBilledSolan_90 || 0) + (r.erectionBilledNahan_90 || 0) + (r.erectionBilledRampur_90 || 0) + (r.erectionBilledRohru_90 || 0));
                    const e90Amt = r.erectionBilledAmount_90 || 0;
                    const e10 = r.erectionBilled_10 ?? ((r.erectionBilledSolan_10 || 0) + (r.erectionBilledNahan_10 || 0) + (r.erectionBilledRampur_10 || 0) + (r.erectionBilledRohru_10 || 0));
                    const e10Amt = r.erectionBilledAmount_10 || 0;
                    const eCum = (r.erectionBilledSolan || 0) + (r.erectionBilledNahan || 0) + (r.erectionBilledRampur || 0) + (r.erectionBilledRohru || 0) || (e90 + e10);
                    const eAmt = (r.erectionBilledAmount || 0) || (e90Amt + e10Amt);

                    totalErection90 += e90;
                    totalErection90Amt += e90Amt;
                    totalErection10 += e10;
                    totalErection10Amt += e10Amt;
                    totalErectionBill += eCum;
                    totalErectionBillAmt += eAmt;

                    totalContractorQty += (r.contractorBilledQty || 0);
                    totalContractorAmt += (r.contractorBilledAmount || 0);

                    totalWipConsumed += (r.wipConsumedSolan || r.wipConsumedNahan || r.wipConsumedRampur || r.wipConsumedRohru || 0);
                    totalWipRequired += (r.wipRequiredSolan || r.wipRequiredNahan || r.wipRequiredRampur || r.wipRequiredRohru || 0);
                    
                    const c = String(r.circle || '').toLowerCase();
                    const itemCircleKey = c === 'solan' || c === 'nahan' || c === 'rampur' || c === 'rohru' ? c : 'solan';
                    const bal = r.allBalances ? r.allBalances[itemCircleKey] : (r.balances || {});
                    
                    totalBalDiLoa += (bal?.diVsLoa || 0);
                    totalBalDiBom += (bal?.diVsBom || 0);
                    totalBalMrn += (bal?.mrn || 0);
                    totalBalMhrov += (bal?.mhrov || 0);
                    totalBalImc += (bal?.imc || 0);
                    totalBalSupplyBill += (bal?.supplyBill || 0);
                    totalBalErectionBill += (bal?.erectionBill || 0);
                  });

                  return (
                    <tr className="bg-slate-800 text-white font-bold text-[11px] sticky bottom-0 z-30">
                      <td className="p-2 bg-slate-800 sticky left-0 bottom-0 z-40 border-r border-slate-700 w-[40px] min-w-[40px] max-w-[40px]"></td>
                      <td className="p-2 bg-slate-800 sticky left-[40px] bottom-0 z-40 border-r border-slate-700 w-[55px] min-w-[55px] max-w-[55px]"></td>
                      <td className="p-2 bg-slate-800 sticky left-[95px] bottom-0 z-40 border-r border-slate-700 w-[80px] min-w-[80px] max-w-[80px]"></td>
                      <td className="p-2 bg-slate-800 sticky left-[175px] bottom-0 z-40 border-r border-slate-700 w-[220px] min-w-[220px] max-w-[220px] font-sans text-right pr-2 truncate">
                        {selectedItems.size > 0 ? `TOTAL (${selectedItems.size} Selected)` : 'TOTAL (Current Page)'}
                      </td>
                      <td className="p-2 bg-slate-800 sticky left-[395px] bottom-0 z-40 border-r border-slate-700 w-[115px] min-w-[115px] max-w-[115px]"></td>
                      <td className="p-2 bg-slate-800 sticky left-[510px] bottom-0 z-40 border-r border-slate-700 w-[85px] min-w-[85px] max-w-[85px]"></td>
                      <td className="p-2 text-right text-amber-300 sticky left-[595px] bottom-0 z-40 bg-slate-800 border-r border-slate-700 w-[95px] min-w-[95px] max-w-[95px]">{fmtTotal(totalLoa)}</td>
                      <td className="p-2 text-right text-amber-300 sticky left-[690px] bottom-0 z-40 bg-slate-800 border-r-2 border-r-amber-400 shadow-[4px_0_8px_-2px_rgba(0,0,0,0.3)] w-[95px] min-w-[95px] max-w-[95px]">{fmtTotal(totalBom)}</td>
                      
                      {showDi && <td className="p-2 text-right text-blue-300 border-r border-slate-700">{fmtTotal(totalDi)}</td>}
                      {showDi && <td className="p-2 text-right text-orange-300 border-r border-slate-700">{fmtTotal(totalBalDiLoa)}</td>}
                      {showDi && <td className="p-2 text-right text-orange-300 border-r border-slate-700">{fmtTotal(totalBalDiBom)}</td>}
                      
                      {showMrn && <td className="p-2 text-right text-emerald-300 border-r border-slate-700">{fmtTotal(totalPi)}</td>}
                      {showMrn && <td className="p-2 text-right text-emerald-300 border-r border-slate-700">{fmtTotal(totalInvQty)}</td>}
                      {showMrn && <td className="p-2 text-right text-orange-300 border-r border-slate-700">{fmtTotal(totalBalMrn)}</td>}
                      
                      {showMhrov && <td className="p-2 text-right text-cyan-300 border-r border-slate-700">{fmtTotal(totalMhrov)}</td>}
                      {showMhrov && <td className="p-2 text-right text-orange-300 border-r border-slate-700">{fmtTotal(totalBalMhrov)}</td>}
                      
                      {showImc && <td className="p-2 text-right text-fuchsia-300 border-r border-slate-700">{fmtTotal(totalJmc)}</td>}
                      {showImc && <td className="p-2 text-right text-orange-300 border-r border-slate-700">{fmtTotal(totalBalImc)}</td>}
                      
                      {showSupplyBill && <td className="p-2 text-right text-indigo-300 border-r border-slate-700">{fmtTotal(totalSupply60)}</td>}
                      {showSupplyBill && <td className="p-2 text-right text-emerald-300 border-r border-slate-700">{fmtTotalAmt(totalSupply60Amt)}</td>}
                      {showSupplyBill && <td className="p-2 text-right text-indigo-300 border-r border-slate-700">{fmtTotal(totalSupply30)}</td>}
                      {showSupplyBill && <td className="p-2 text-right text-emerald-300 border-r border-slate-700">{fmtTotalAmt(totalSupply30Amt)}</td>}
                      {showSupplyBill && <td className="p-2 text-right text-indigo-300 border-r border-slate-700">{fmtTotal(totalSupply10)}</td>}
                      {showSupplyBill && <td className="p-2 text-right text-emerald-300 border-r border-slate-700">{fmtTotalAmt(totalSupply10Amt)}</td>}
                      {showSupplyBill && <td className="p-2 text-right text-indigo-300 font-bold border-r border-slate-700">{fmtTotal(totalSupplyBill)}</td>}
                      {showSupplyBill && <td className="p-2 text-right text-emerald-300 font-bold border-r border-slate-700">{fmtTotalAmt(totalSupplyBillAmt)}</td>}
                      {showSupplyBill && <td className="p-2 text-right text-orange-300 border-r border-slate-700">{fmtTotal(totalBalSupplyBill)}</td>}
                      
                      {showErectionBill && <td className="p-2 text-right text-violet-300 border-r border-slate-700">{fmtTotal(totalErection90)}</td>}
                      {showErectionBill && <td className="p-2 text-right text-emerald-300 border-r border-slate-700">{fmtTotalAmt(totalErection90Amt)}</td>}
                      {showErectionBill && <td className="p-2 text-right text-violet-300 border-r border-slate-700">{fmtTotal(totalErection10)}</td>}
                      {showErectionBill && <td className="p-2 text-right text-emerald-300 border-r border-slate-700">{fmtTotalAmt(totalErection10Amt)}</td>}
                      {showErectionBill && <td className="p-2 text-right text-violet-300 font-bold border-r border-slate-700">{fmtTotal(totalErectionBill)}</td>}
                      {showErectionBill && <td className="p-2 text-right text-emerald-300 font-bold border-r border-slate-700">{fmtTotalAmt(totalErectionBillAmt)}</td>}
                      {showErectionBill && <td className="p-2 text-right text-orange-300 border-r border-slate-700">{fmtTotal(totalBalErectionBill)}</td>}

                      {showContractorBill && <td className="p-2 text-right text-purple-300 border-r border-slate-700">{fmtTotal(totalContractorQty)}</td>}
                      {showContractorBill && <td className="p-2 text-right text-emerald-300 font-bold border-r border-slate-700">{fmtTotalAmt(totalContractorAmt)}</td>}

                      {showWipConsumed && <td className="p-2 text-right text-rose-300 border-r border-slate-700">{fmtTotal(totalWipConsumed)}</td>}
                      {showWipRequired && <td className="p-2 text-right text-emerald-300 border-r border-slate-700">{fmtTotal(totalWipRequired)}</td>}
                    </tr>
                  );
                })()}
              </tfoot>
            </table>
          </div>
        )}

        {/* Pagination Bar */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row justify-between items-center text-xs text-slate-600 gap-3">
          <div>
            Showing <span className="font-bold text-slate-900">{data.length > 0 ? (Number(filters.page || 1) - 1) * Number(filters.limit || 50) + 1 : 0}</span> to{' '}
            <span className="font-bold text-slate-900">{Math.min(Number(filters.page || 1) * Number(filters.limit || 50), totalItems)}</span> of{' '}
            <span className="font-bold text-slate-900">{totalItems}</span> master items
          </div>

          <div className="flex items-center gap-2">
            <select
              value={filters.limit || '50'}
              onChange={e => { setFilter('limit', e.target.value); setFilter('page', '1'); }}
              className="bg-white border border-slate-300 rounded px-2 py-1 text-xs"
            >
              <option value={25}>25 items per page</option>
              <option value={50}>50 items per page</option>
              <option value={100}>100 items per page</option>
              <option value={200}>200 items per page</option>
              <option value={250}>250 items per page</option>
              <option value={350}>350 items per page</option>
              <option value={450}>450 items per page</option>
              <option value={500}>500 items per page</option>
              <option value={550}>550 items per page</option>
              <option value={1000}>1000 items per page</option>
              <option value={1300}>1300 items per page</option>
              <option value={1600}>1600 items per page</option>
              <option value={2300}>2300 items per page</option>
              <option value={2700}>2700 items per page</option>
              <option value={3200}>3200 items per page</option>
              <option value={3500}>3500 items per page</option>
              <option value={4000}>4000 items per page</option>
              <option value={4300}>4300 items per page</option>
              <option value={4800}>4800 items per page</option>
              <option value={5000}>5000 items per page</option>
              <option value={5300}>5300 items per page</option>
            </select>

            <button
              disabled={Number(filters.page || 1) <= 1}
              onClick={() => setFilter('page', String(Math.max(1, Number(filters.page || 1) - 1)))}
              className="px-3 py-1 bg-white border border-slate-300 rounded hover:bg-slate-100 disabled:opacity-50 font-medium"
            >
              Previous
            </button>
            <span className="px-2 font-bold text-slate-800">Page {filters.page || 1} of {Math.ceil(totalItems / Number(filters.limit || 50)) || 1}</span>
            <button
              disabled={Number(filters.page || 1) * Number(filters.limit || 50) >= totalItems}
              onClick={() => setFilter('page', String(Number(filters.page || 1) + 1))}
              className="px-3 py-1 bg-white border border-slate-300 rounded hover:bg-slate-100 disabled:opacity-50 font-medium"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
