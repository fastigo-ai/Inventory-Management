'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { getSiteContractorSummary } from '@/features/site-portal/api/siteReports.api';
import { getContractors } from '@/features/contractors/api/contractors.api';
import { 
  Users, 
  ArrowLeft, 
  Download, 
  Loader2, 
  Search, 
  RefreshCw, 
  MapPin, 
  Package as PackageIcon, 
  CheckCircle2, 
  RotateCcw, 
  Boxes, 
  Filter, 
  X, 
  Building2, 
  TrendingUp, 
  Wrench,
  ChevronDown,
  ChevronRight
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '@/shared/store/auth.store';

// Format up to 3 decimal places if in point, whole number without decimal
const formatQty = (val: number | undefined | null): string => {
  if (val === undefined || val === null || isNaN(val)) return '0';
  const rounded = Math.round((Number(val) + Number.EPSILON) * 1000) / 1000;
  if (rounded === 0) return '0';
  return rounded % 1 === 0 ? rounded.toLocaleString('en-IN') : rounded.toLocaleString('en-IN', { maximumFractionDigits: 3 });
};

export default function SiteContractorSummaryPage() {
  const router = useRouter();
  const { user } = useAuthStore();
  
  const [contractors, setContractors] = useState<any[]>([]);
  const [filters, setFilters] = useState({ 
    contractorId: '', 
    package: user?.assignedPackage || '', 
    circle: user?.assignedCircle || '' 
  });
  const [rawItems, setRawItems] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [contractorName, setContractorName] = useState('');

  // Table & Filter States
  const [searchQuery, setSearchQuery] = useState('');
  const [hideZero, setHideZero] = useState(false);
  const [viewMode, setViewMode] = useState<'item' | 'loa' | 'activity'>('item');

  // Sync user circle and package once auth state is loaded
  useEffect(() => {
    if (user) {
      setFilters(prev => {
        let pkg = prev.package;
        if (!pkg && user.assignedPackage) {
          const norm = user.assignedPackage.toLowerCase().replace(/\s+/g, '');
          if (norm.includes('package1') || norm.includes('s/n')) {
            pkg = 'Package 1(S/N)';
          } else if (norm.includes('package2') || norm.includes('r/r')) {
            pkg = 'Package 2(R/R)';
          } else {
            pkg = user.assignedPackage;
          }
        }

        let circle = prev.circle;
        if (!circle && user.assignedCircle) {
          const cLower = user.assignedCircle.toLowerCase().trim();
          if (cLower === 'rohru') circle = 'Rohru';
          else if (cLower === 'rampur') circle = 'Rampur';
          else if (cLower === 'solan') circle = 'Solan';
          else if (cLower === 'nahan') circle = 'Nahan';
          else circle = user.assignedCircle;
        }

        return {
          ...prev,
          package: pkg,
          circle: circle
        };
      });
    }
  }, [user]);

  useEffect(() => {
    const fetchInitial = async () => {
      try {
        const locationParam = user?.assignedCircle || undefined;
        const cRes = await getContractors(locationParam, undefined, 1, 1000);
        const list = cRes?.data?.contractors || cRes?.contractors || [];
        setContractors(list);
        if (list.length > 0 && !filters.contractorId) {
          setFilters(f => ({ ...f, contractorId: 'ALL' }));
        }
      } catch (err) {
        console.error('Error fetching contractors', err);
      }
    };
    fetchInitial();
  }, [user?.assignedCircle]);

  useEffect(() => {
    if (filters.contractorId) {
      fetchReport();
    }
  }, [filters.contractorId, filters.package, filters.circle]);

  const fetchReport = async () => {
    try {
      setIsLoading(true);
      const payload = { ...filters };
      if (!payload.contractorId) payload.contractorId = 'ALL';
      const res = await getSiteContractorSummary(payload);
      setRawItems(res.data || []);
      if (payload.contractorId === 'ALL') {
        setContractorName('All Contractors');
      } else {
        const c = contractors.find(c => c._id === payload.contractorId);
        if (c) {
          setContractorName(c.dynamicData?.companyName || c.dynamicData?.displayName || c.name || '');
        }
      }
    } catch (err) {
      toast.error('Failed to fetch summary report');
    } finally {
      setIsLoading(false);
    }
  };

  // Filter items based on live search and hideZero flag
  const filteredData = useMemo(() => {
    return rawItems.filter(row => {
      // Live search filter
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const isNumeric = !isNaN(Number(q)) && q !== '';
        
        if (isNumeric) {
          if ((row.tempCode || '').toLowerCase() !== q && (row.loaSrNo || '').toLowerCase() !== q) return false;
        } else {
          const matchesTemp = (row.tempCode || '').toLowerCase().includes(q);
          const matchesLoa = (row.loaSrNo || '').toLowerCase().includes(q);
          const matchesName = (row.itemName || '').toLowerCase().includes(q);
          const matchesActivity = (row.activity || '').toLowerCase().includes(q);
          if (!matchesTemp && !matchesLoa && !matchesName && !matchesActivity) return false;
        }
      }
      // Hide zero balance filter
      if (hideZero) {
        const totalActivity = (row.jmcDone || 0) + (row.wipConsumed || 0) + (row.wipRequired || 0) + (row.totalIssued || 0) + (row.totalReturned || 0) + (row.todayTotalBalance || 0);
        if (totalActivity === 0) return false;
      }
      return true;
    });
  }, [rawItems, searchQuery, hideZero]);

  const [expandedActivities, setExpandedActivities] = useState<Record<string, boolean>>({});

  const toggleActivity = (act: string) => {
    setExpandedActivities(prev => ({ ...prev, [act]: !prev[act] }));
  };

  const displayData = useMemo(() => {
    if (viewMode === 'loa') return filteredData;

    if (viewMode === 'item') {
      // Group by Temp Code (or itemName if no tempCode)
      const tempMap = new Map<string, any>();
      filteredData.forEach(row => {
        const tc = String(row.tempCode || '').trim();
        const key = tc ? `TC_${tc.toLowerCase()}` : `NAME_${String(row.itemName || '').trim().toLowerCase()}`;
        if (!tempMap.has(key)) {
          tempMap.set(key, {
            itemId: row.itemId,
            tempCode: tc || '-',
            itemName: row.itemName || '',
            jmcDone: 0,
            wipConsumed: 0,
            wipRequired: 0,
            totalWip: 0,
            totalIwipJmc: 0,
            totalIssued: 0,
            totalReturned: 0,
            todayTotalBalance: 0,
            finalBalQty: 0,
            loaCount: 0
          });
        }
        const agg = tempMap.get(key);
        if (!agg.itemName && row.itemName) agg.itemName = row.itemName;
        agg.jmcDone += (row.jmcDone || 0);
        agg.wipConsumed += (row.wipConsumed || 0);
        agg.wipRequired += (row.wipRequired || 0);
        agg.totalWip += (row.totalWip || 0);
        agg.totalIwipJmc += (row.totalIwipJmc || 0);
        agg.totalIssued += (row.totalIssued || 0);
        agg.totalReturned += (row.totalReturned || 0);
        agg.todayTotalBalance += (row.todayTotalBalance || 0);
        agg.finalBalQty += (row.finalBalQty || 0);
        agg.loaCount += 1;
      });
      return Array.from(tempMap.values()).sort((a, b) =>
        String(a.tempCode || '').localeCompare(String(b.tempCode || ''), undefined, { numeric: true, sensitivity: 'base' })
      );
    }
    
    // Group by Activity while preserving all items under each activity
    const activityMap = new Map<string, any>();
    filteredData.forEach(row => {
      const act = (row.activity || 'Uncategorized').trim();
      if (!activityMap.has(act)) {
        activityMap.set(act, {
          activity: act,
          jmcDone: 0,
          wipConsumed: 0,
          wipRequired: 0,
          totalWip: 0,
          totalIwipJmc: 0,
          totalIssued: 0,
          totalReturned: 0,
          todayTotalBalance: 0,
          finalBalQty: 0,
          items: [] as any[]
        });
      }
      const agg = activityMap.get(act);
      agg.jmcDone += (row.jmcDone || 0);
      agg.wipConsumed += (row.wipConsumed || 0);
      agg.wipRequired += (row.wipRequired || 0);
      agg.totalWip += (row.totalWip || 0);
      agg.totalIwipJmc += (row.totalIwipJmc || 0);
      agg.totalIssued += (row.totalIssued || 0);
      agg.totalReturned += (row.totalReturned || 0);
      agg.todayTotalBalance += (row.todayTotalBalance || 0);
      agg.finalBalQty += (row.finalBalQty || 0);
      agg.items.push(row);
    });
    return Array.from(activityMap.values())
      .map(agg => ({
        ...agg,
        items: agg.items.sort((a: any, b: any) =>
          String(a.loaSrNo || '').localeCompare(String(b.loaSrNo || ''), undefined, { numeric: true, sensitivity: 'base' })
        )
      }))
      .sort((a, b) => a.activity.localeCompare(b.activity));
  }, [filteredData, viewMode]);

  // Calculate totals for KPI cards
  const totals = useMemo(() => {
    return rawItems.reduce((acc, r) => {
      acc.jmcDone += r.jmcDone || 0;
      acc.wipConsumed += r.wipConsumed || 0;
      acc.wipRequired += r.wipRequired || 0;
      acc.totalWip += r.totalWip || 0;
      acc.totalIwipJmc += r.totalIwipJmc || 0;
      acc.totalIssued += r.totalIssued || 0;
      acc.totalReturned += r.totalReturned || 0;
      acc.todayTotalBalance += r.todayTotalBalance || 0;
      acc.finalBalQty += r.finalBalQty || 0;
      return acc;
    }, {
      jmcDone: 0,
      wipConsumed: 0,
      wipRequired: 0,
      totalWip: 0,
      totalIwipJmc: 0,
      totalIssued: 0,
      totalReturned: 0,
      todayTotalBalance: 0,
      finalBalQty: 0
    });
  }, [rawItems]);

  const handleActionChange = (action: string, row: any) => {
    if (action === 'demand-issue') {
      const qs = new URLSearchParams();
      if (row.tempCode) qs.set('tempCode', row.tempCode);
      if (row.itemId) qs.set('itemId', row.itemId);
      if (row.itemName) qs.set('itemName', row.itemName);
      if (row.activity) qs.set('activity', row.activity);
      if (filters.contractorId && filters.contractorId !== 'ALL') qs.set('contractorId', filters.contractorId);
      if (contractorName && contractorName !== 'All Contractors') qs.set('contractorName', contractorName);
      if (filters.package) qs.set('package', filters.package);
      if (filters.circle) qs.set('circle', filters.circle);
      if (row.finalBalQty !== undefined && row.finalBalQty !== null) {
        qs.set('finalBalQty', String(row.finalBalQty));
      }
      if (row.wipConsumed !== undefined && row.wipConsumed !== null) {
        qs.set('wipConsumed', String(row.wipConsumed));
      }
      if (row.wipRequired !== undefined && row.wipRequired !== null) {
        qs.set('wipRequired', String(row.wipRequired));
      }
      if (row.jmcDone !== undefined && row.jmcDone !== null) {
        qs.set('jmcDone', String(row.jmcDone));
      }
      if (row.totalIssued !== undefined && row.totalIssued !== null) {
        qs.set('alreadyIssuedQty', String(row.totalIssued));
      }
      if (row.todayTotalBalance !== undefined && row.todayTotalBalance !== null) {
        qs.set('todayTotalBalance', String(row.todayTotalBalance));
      }
      
      router.push(`/site-portal/demand-notes/new?${qs.toString()}`);
    } else if (action === 'demand-return') {
      const qs = new URLSearchParams();
      if (row.tempCode) qs.set('tempCode', row.tempCode);
      if (row.itemId) qs.set('itemId', row.itemId);
      if (row.itemName) qs.set('itemName', row.itemName);
      if (row.activity) qs.set('activity', row.activity);
      if (filters.contractorId && filters.contractorId !== 'ALL') qs.set('contractorId', filters.contractorId);
      if (contractorName && contractorName !== 'All Contractors') qs.set('contractorName', contractorName);
      if (filters.package) qs.set('package', filters.package);
      if (filters.circle) qs.set('circle', filters.circle);
      if (row.todayTotalBalance !== undefined && row.todayTotalBalance !== null) {
        qs.set('returnQty', String(row.todayTotalBalance));
      }
      
      router.push(`/store/contractor-return/new?${qs.toString()}`);
    }
  };

  const exportCsv = () => {
    if (!displayData.length) return;
    const headers = viewMode === 'loa' ? [
      'LOA Sr No', 'Temp Code', 'Item Name', 'Activity', 'JMC Done', 'WIP Consumed', 'WIP To Be Required',
      'Total WIP', 'Total IWIP+JMC Qty', 'Total Issued from Store', 'Return',
      'Today Total Balance', 'Contractor Balance', 'Items to be Required'
    ] : viewMode === 'item' ? [
      'Temp Code', 'Item Name', 'JMC Done', 'WIP Consumed', 'WIP To Be Required',
      'Total WIP', 'Total IWIP+JMC Qty', 'Total Issued from Store', 'Return',
      'Today Total Balance', 'Contractor Balance', 'Items to be Required'
    ] : [
      'Activity', 'JMC Done', 'WIP Consumed', 'WIP To Be Required',
      'Total WIP', 'Total IWIP+JMC Qty', 'Total Issued from Store', 'Return',
      'Today Total Balance', 'Contractor Balance', 'Items to be Required'
    ];
    const rows = displayData.map(r => viewMode === 'loa' ? [
      `"${r.loaSrNo || ''}"`, `"${r.tempCode || ''}"`, `"${(r.itemName || '').replace(/"/g, '""')}"`, `"${r.activity || ''}"`, r.jmcDone || 0, r.wipConsumed || 0, r.wipRequired || 0,
      r.totalWip || 0, r.totalIwipJmc || 0, r.totalIssued || 0, r.totalReturned || 0,
      r.todayTotalBalance || 0, (r.todayTotalBalance || 0) - (r.jmcDone || 0) - (r.wipConsumed || 0), r.finalBalQty || 0
    ] : viewMode === 'item' ? [
      `"${r.tempCode || ''}"`, `"${(r.itemName || '').replace(/"/g, '""')}"`, r.jmcDone || 0, r.wipConsumed || 0, r.wipRequired || 0,
      r.totalWip || 0, r.totalIwipJmc || 0, r.totalIssued || 0, r.totalReturned || 0,
      r.todayTotalBalance || 0, (r.todayTotalBalance || 0) - (r.jmcDone || 0) - (r.wipConsumed || 0), r.finalBalQty || 0
    ] : [
      `"${r.activity || ''}"`, r.jmcDone || 0, r.wipConsumed || 0, r.wipRequired || 0,
      r.totalWip || 0, r.totalIwipJmc || 0, r.totalIssued || 0, r.totalReturned || 0,
      r.todayTotalBalance || 0, (r.todayTotalBalance || 0) - (r.jmcDone || 0) - (r.wipConsumed || 0), r.finalBalQty || 0
    ]);
    const csvContent = [
      headers.join(','),
      ...rows.map(e => e.join(','))
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `Site_Contractor_Summary_${(contractorName || 'All').replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-slate-50">
      {/* Sticky Top Header */}
      <div className="bg-white border-b border-slate-200 px-6 py-4 sticky top-0 z-20 shadow-xs">
        <div className="max-w-7xl mx-auto flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <Link 
              href="/site-portal" 
              className="inline-flex items-center text-xs font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-900 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5 mr-1.5" /> Back to Site Portal
            </Link>

            <div className="flex items-center gap-3">
              <button
                onClick={fetchReport}
                disabled={isLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:border-slate-300 transition-all shadow-xs disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>

              <button
                onClick={exportCsv}
                disabled={isLoading || !displayData.length}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 rounded-lg shadow-xs transition-all disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            </div>
          </div>

          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="p-3 bg-indigo-50 border border-indigo-200 text-indigo-700 rounded-xl shadow-2xs">
                <Users className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-slate-900 tracking-tight">Site Contractor Summary</h1>
                <p className="text-xs text-slate-500 mt-0.5">
                  Track site progress, store issues, returns, WIP & JMC reconciliation for site contractors
                </p>
              </div>
            </div>

            {contractorName && (
              <div className="flex items-center gap-2 bg-indigo-50/70 border border-indigo-100 px-3.5 py-2 rounded-lg text-xs font-medium text-indigo-900">
                <Building2 className="w-4 h-4 text-indigo-600" />
                <span>Selected: <strong className="font-semibold text-indigo-950">{contractorName}</strong></span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="max-w-7xl mx-auto w-full px-6 py-6 space-y-6">
        
        {/* Filters Card */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs transition-all">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5 uppercase tracking-wider">
                Contractor
              </label>
              <div className="relative">
                <select 
                  value={filters.contractorId} 
                  onChange={(e) => setFilters(f => ({ ...f, contractorId: e.target.value }))}
                  className="w-full h-10 pl-3 pr-8 bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all shadow-2xs"
                >
                  <option value="ALL">All Contractors</option>
                  {contractors.map(c => (
                    <option key={c._id} value={c._id}>
                      {c.dynamicData?.companyName || c.dynamicData?.displayName || c.name || c._id}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5 uppercase tracking-wider">
                Package
              </label>
              <div className="relative">
                <select 
                  value={filters.package} 
                  onChange={(e) => setFilters(f => ({ ...f, package: e.target.value }))}
                  className="w-full h-10 pl-3 pr-8 bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all shadow-2xs cursor-pointer"
                >
                  <option value="">All Packages</option>
                  <option value="Package 1(S/N)">Package 1(S/N)</option>
                  <option value="Package 2(R/R)">Package 2(R/R)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5 uppercase tracking-wider">
                Circle
              </label>
              <div className="relative">
                <select 
                  value={filters.circle} 
                  onChange={(e) => setFilters(f => ({ ...f, circle: e.target.value }))}
                  className="w-full h-10 pl-3 pr-8 bg-white border border-slate-200 rounded-xl text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all shadow-2xs cursor-pointer"
                >
                  <option value="">All Circles</option>
                  <option value="Nahan">Nahan</option>
                  <option value="Solan">Solan</option>
                  <option value="Rampur">Rampur</option>
                  <option value="Rohru">Rohru</option>
                </select>
              </div>
            </div>

            <button
              onClick={fetchReport}
              disabled={isLoading}
              className="h-10 px-6 inline-flex items-center justify-center gap-2 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 active:from-indigo-800 active:to-violet-800 text-white text-sm font-semibold rounded-xl shadow-sm transition-all disabled:opacity-50 cursor-pointer"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Generating...
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" /> Generate Summary
                </>
              )}
            </button>
          </div>
        </div>

        {/* KPI Stat Cards (Only display when data exists) */}
        {rawItems.length > 0 && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
              <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs">
                <div className="flex items-center justify-between text-slate-500 mb-1.5">
                  <span className="text-xs font-medium uppercase tracking-wider">JMC Done</span>
                  <div className="p-1.5 bg-emerald-50 text-emerald-600 rounded-lg">
                    <CheckCircle2 className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-xl font-bold text-slate-900 font-mono">{formatQty(totals.jmcDone)}</div>
                <p className="text-[11px] text-slate-400 mt-1">Verified work completed</p>
              </div>

              <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs">
                <div className="flex items-center justify-between text-slate-500 mb-1.5">
                  <span className="text-xs font-medium uppercase tracking-wider">Total WIP</span>
                  <div className="p-1.5 bg-purple-50 text-purple-600 rounded-lg">
                    <Wrench className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-xl font-bold text-purple-900 font-mono">{formatQty(totals.totalWip)}</div>
                <p className="text-[11px] text-purple-600/70 mt-1">Consumed + Required</p>
              </div>

              <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs">
                <div className="flex items-center justify-between text-slate-500 mb-1.5">
                  <span className="text-xs font-medium uppercase tracking-wider">Issued from Store</span>
                  <div className="p-1.5 bg-blue-50 text-blue-600 rounded-lg">
                    <Boxes className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-xl font-bold text-slate-900 font-mono">{formatQty(totals.totalIssued)}</div>
                <p className="text-[11px] text-slate-400 mt-1">Total material issued</p>
              </div>

              <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs">
                <div className="flex items-center justify-between text-slate-500 mb-1.5">
                  <span className="text-xs font-medium uppercase tracking-wider">Returned</span>
                  <div className="p-1.5 bg-amber-50 text-amber-600 rounded-lg">
                    <RotateCcw className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-xl font-bold text-slate-900 font-mono">{formatQty(totals.totalReturned)}</div>
                <p className="text-[11px] text-slate-400 mt-1">Returned to store</p>
              </div>

              <div className="bg-white p-4 rounded-xl border border-indigo-100 bg-gradient-to-b from-indigo-50/40 to-white shadow-2xs col-span-2 md:col-span-1">
                <div className="flex items-center justify-between text-slate-500 mb-1.5">
                  <span className="text-xs font-medium uppercase tracking-wider text-indigo-800">Store Balance</span>
                  <div className="p-1.5 bg-indigo-100 text-indigo-700 rounded-lg">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-xl font-bold text-indigo-950 font-mono">{formatQty(totals.todayTotalBalance)}</div>
                <p className="text-[11px] text-indigo-600 mt-1">Net store balance</p>
              </div>
            </div>

            {/* Table Search & Live Filters Bar */}
            <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-2xs flex flex-col md:flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <div className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200">
                  <button 
                    onClick={() => setViewMode('item')}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${viewMode === 'item' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                  >
                    By Item
                  </button>
                  <button 
                    onClick={() => setViewMode('loa')}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${viewMode === 'loa' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                  >
                    By LOA Serial
                  </button>
                  <button 
                    onClick={() => setViewMode('activity')}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${viewMode === 'activity' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                  >
                    By Activity
                  </button>
                </div>
              </div>

              <div className="relative w-full md:w-80">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input 
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter by Temp Code or Item Name..."
                  className="w-full h-9 pl-9 pr-8 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all"
                />
                {searchQuery && (
                  <button 
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-4 w-full md:w-auto justify-end">
                {viewMode === 'activity' && displayData.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const allExpanded = displayData.every(d => expandedActivities[d.activity]);
                      if (allExpanded) {
                        setExpandedActivities({});
                      } else {
                        const next: Record<string, boolean> = {};
                        displayData.forEach(d => { next[d.activity] = true; });
                        setExpandedActivities(next);
                      }
                    }}
                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 bg-indigo-50 px-2.5 py-1 rounded-md border border-indigo-200 cursor-pointer"
                  >
                    {displayData.every(d => expandedActivities[d.activity]) ? 'Collapse All' : 'Expand All'}
                  </button>
                )}
                <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors">
                  <input 
                    type="checkbox"
                    checked={hideZero}
                    onChange={(e) => setHideZero(e.target.checked)}
                    className="w-4 h-4 text-indigo-600 border-slate-300 rounded focus:ring-indigo-500 accent-indigo-600 cursor-pointer"
                  />
                  Hide zero balance items
                </label>

                <div className="text-xs text-slate-500 border-l border-slate-200 pl-4 font-medium">
                  Showing <span className="font-semibold text-slate-800">{displayData.length}</span> items
                </div>
              </div>
            </div>
          </>
        )}

        {/* Data Table */}
        {isLoading ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-xs">
            <Loader2 className="w-8 h-8 text-indigo-600 animate-spin mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-700">Fetching Site Contractor Summary...</p>
            <p className="text-xs text-slate-400 mt-1">Aggregating store issues, returns, JMC and WIP entries</p>
          </div>
        ) : filteredData.length > 0 ? (
          <div className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
            
            {/* Context Header */}
            <div className="bg-slate-900 text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-4">
                <span className="font-semibold text-slate-200">Contractor: <strong className="text-white font-bold">{contractorName}</strong></span>
                <span className="text-slate-400">|</span>
                <span>Package: <strong className="text-amber-300">{filters.package || 'All'}</strong></span>
                <span className="text-slate-400">|</span>
                <span>Circle: <strong className="text-amber-300">{filters.circle || 'All'}</strong></span>
              </div>
              <div className="text-slate-400 text-[11px]">
                Sub Div: - | Feeder: -
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse min-w-[1280px]">
                <thead>
                  <tr className="bg-slate-100/80 border-b border-slate-200 text-slate-700 font-semibold uppercase tracking-wider">
                    {viewMode === 'loa' ? (
                      <>
                        <th className="p-3 border-r border-slate-200/60 w-24">LOA Sr No</th>
                        <th className="p-3 border-r border-slate-200/60 w-24">Temp Code</th>
                        <th className="p-3 border-r border-slate-200/60 min-w-[220px]">Item Description</th>
                        <th className="p-3 border-r border-slate-200/60 min-w-[120px]">Activity</th>
                      </>
                    ) : viewMode === 'item' ? (
                      <>
                        <th className="p-3 border-r border-slate-200/60 w-24">Temp Code</th>
                        <th className="p-3 border-r border-slate-200/60 min-w-[240px]">Item Description</th>
                      </>
                    ) : (
                      <th className="p-3 border-r border-slate-200/60 min-w-[280px]">Activity / Item (LOA Sr No)</th>
                    )}
                    <th className="p-3 border-r border-slate-200/60 text-right w-24 bg-emerald-50/50 text-emerald-900">JMC Done</th>
                    <th className="p-3 border-r border-slate-200/60 text-right w-28 bg-purple-50/40 text-purple-900">WIP Consumed</th>
                    <th className="p-3 border-r border-slate-200/60 text-right w-28 bg-purple-50/40 text-purple-900">WIP Required</th>
                    <th className="p-3 border-r border-slate-200/60 text-right w-24 bg-purple-100/60 text-purple-950 font-bold">Total WIP</th>
                    <th className="p-3 border-r border-slate-200/60 text-right w-32 bg-indigo-50/60 text-indigo-950 font-bold">IWIP + JMC</th>
                    <th className="p-3 border-r border-slate-200/60 text-right w-28 bg-blue-50/50 text-blue-900">Store Issued</th>
                    <th className="p-3 border-r border-slate-200/60 text-right w-24 bg-amber-50/50 text-amber-900">Returned</th>
                    <th className="p-3 border-r border-slate-200/60 text-right w-32 bg-indigo-100/70 text-indigo-950 font-bold">Store Balance</th>
                    <th className="p-3 border-r border-slate-200/60 text-right w-28 bg-blue-100/70 text-blue-950 font-bold">Contractor Balance</th>
                    <th className="p-3 border-r border-slate-200/60 text-right w-28 font-bold">Items to be Required</th>
                    {(viewMode === 'item' || viewMode === 'loa') && (
                      <th className="p-3 text-center min-w-[160px]">Action Required</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 text-slate-700">
                  {displayData.map((row, i) => {
                    const isNeg = (row.finalBalQty || 0) < 0;
                    const isExpanded = viewMode === 'activity' && !!expandedActivities[row.activity];
                    return (
                      <React.Fragment key={`${row.activity || row.itemId || i}-${i}`}>
                      <tr
                        onClick={viewMode === 'activity' ? () => toggleActivity(row.activity) : undefined}
                        className={`hover:bg-indigo-50/30 transition-colors ${viewMode === 'activity' ? 'cursor-pointer bg-slate-50/40' : ''}`}
                      >
                        {viewMode === 'loa' ? (
                          <>
                            <td className="p-3 font-mono font-semibold text-indigo-700 border-r border-slate-200/50">
                              {row.loaSrNo || '-'}
                            </td>
                            <td className="p-3 font-mono font-semibold text-slate-900 border-r border-slate-200/50">
                              {row.tempCode || '-'}
                            </td>
                            <td className="p-3 border-r border-slate-200/50 font-medium text-slate-800">
                              {row.itemName}
                            </td>
                            <td className="p-3 border-r border-slate-200/50 text-slate-600">
                              {row.activity || '-'}
                            </td>
                          </>
                        ) : viewMode === 'item' ? (
                          <>
                            <td className="p-3 font-mono font-semibold text-slate-900 border-r border-slate-200/50">
                              {row.tempCode || '-'}
                            </td>
                            <td className="p-3 border-r border-slate-200/50 font-medium text-slate-800">
                              {row.itemName}
                            </td>
                          </>
                        ) : (
                          <td className="p-3 border-r border-slate-200/50 font-semibold text-slate-800">
                            <div className="flex items-center gap-2">
                              {isExpanded ? <ChevronDown className="w-4 h-4 text-indigo-600 shrink-0" /> : <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />}
                              <span>{row.activity}</span>
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 shrink-0">
                                {row.items?.length || 0} items
                              </span>
                            </div>
                          </td>
                        )}
                        <td className="p-3 text-right font-mono border-r border-slate-200/50 bg-emerald-50/20 text-emerald-900">
                          {formatQty(row.jmcDone)}
                        </td>
                        <td className="p-3 text-right font-mono border-r border-slate-200/50 bg-purple-50/10">
                          {formatQty(row.wipConsumed)}
                        </td>
                        <td className="p-3 text-right font-mono border-r border-slate-200/50 bg-purple-50/10">
                          {formatQty(row.wipRequired)}
                        </td>
                        <td className="p-3 text-right font-mono font-semibold border-r border-slate-200/50 bg-purple-50/30 text-purple-900">
                          {formatQty(row.totalWip)}
                        </td>
                        <td className="p-3 text-right font-mono font-bold border-r border-slate-200/50 bg-indigo-50/30 text-indigo-950">
                          {formatQty(row.totalIwipJmc)}
                        </td>
                        <td className="p-3 text-right font-mono border-r border-slate-200/50 bg-blue-50/20 text-blue-900">
                          {formatQty(row.totalIssued)}
                        </td>
                        <td className="p-3 text-right font-mono border-r border-slate-200/50 bg-amber-50/20 text-amber-900">
                          {formatQty(row.totalReturned)}
                        </td>
                        <td className="p-3 text-right font-mono font-bold border-r border-slate-200/50 bg-indigo-50/50 text-indigo-950">
                          {formatQty(row.todayTotalBalance)}
                        </td>
                        <td className="p-3 text-right font-mono font-bold border-r border-slate-200/50 bg-blue-50/50 text-blue-950">
                          {formatQty((row.todayTotalBalance || 0) - (row.jmcDone || 0) - (row.wipConsumed || 0))}
                        </td>
                        <td className="p-3 text-right font-mono font-bold border-r border-slate-200/50">
                          <span className={`inline-block px-2 py-0.5 rounded-md ${isNeg ? 'bg-red-50 text-red-700 border border-red-200' : 'text-slate-800'}`}>
                            {formatQty(row.finalBalQty)}
                          </span>
                        </td>
                        {(viewMode === 'item' || viewMode === 'loa') && (
                          <td className="p-2 text-center">
                            <select
                              className="w-full text-xs py-1 px-2 bg-white border border-slate-200 rounded-lg text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 shadow-2xs cursor-pointer"
                              onChange={(e) => handleActionChange(e.target.value, row)}
                              defaultValue=""
                            >
                              <option value="" disabled>Select Action</option>
                              <option value="demand-issue">1. Demand for Issue Qty</option>
                              <option value="demand-return">2. Demand to Return Qty</option>
                              <option value="nil">3. NO Balance - NIL</option>
                            </select>
                          </td>
                        )}
                      </tr>
                      {isExpanded && (row.items || []).map((subItem: any, subIdx: number) => {
                        const subNeg = (subItem.finalBalQty || 0) < 0;
                        return (
                          <tr key={`${row.activity}-sub-${subItem.loaSrNo || subItem.itemId || subIdx}-${subIdx}`} className="bg-white hover:bg-slate-50/80 text-[11px]">
                            <td className="py-2 pl-9 pr-3 border-r border-slate-200/50">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                                  LOA: {subItem.loaSrNo || '-'}
                                </span>
                                <span className="font-mono font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                  Temp: {subItem.tempCode || '-'}
                                </span>
                                <span className="font-medium text-slate-800">{subItem.itemName}</span>
                              </div>
                            </td>
                            <td className="py-2 px-3 text-right font-mono border-r border-slate-200/50 text-emerald-800">{formatQty(subItem.jmcDone)}</td>
                            <td className="py-2 px-3 text-right font-mono border-r border-slate-200/50 text-purple-800">{formatQty(subItem.wipConsumed)}</td>
                            <td className="py-2 px-3 text-right font-mono border-r border-slate-200/50 text-purple-800">{formatQty(subItem.wipRequired)}</td>
                            <td className="py-2 px-3 text-right font-mono font-semibold border-r border-slate-200/50 text-purple-900">{formatQty(subItem.totalWip)}</td>
                            <td className="py-2 px-3 text-right font-mono font-bold border-r border-slate-200/50 text-indigo-900">{formatQty(subItem.totalIwipJmc)}</td>
                            <td className="py-2 px-3 text-right font-mono border-r border-slate-200/50 text-blue-800">{formatQty(subItem.totalIssued)}</td>
                            <td className="py-2 px-3 text-right font-mono border-r border-slate-200/50 text-amber-800">{formatQty(subItem.totalReturned)}</td>
                            <td className="py-2 px-3 text-right font-mono font-bold border-r border-slate-200/50 text-indigo-900">{formatQty(subItem.todayTotalBalance)}</td>
                            <td className="py-2 px-3 text-right font-mono font-bold border-r border-slate-200/50 text-blue-900">{formatQty((subItem.todayTotalBalance || 0) - (subItem.jmcDone || 0) - (subItem.wipConsumed || 0))}</td>
                            <td className="py-2 px-3 text-right font-mono font-bold border-r border-slate-200/50">
                              <span className={`inline-block px-1.5 py-0.5 rounded ${subNeg ? 'bg-red-50 text-red-700 border border-red-200' : 'text-slate-800'}`}>
                                {formatQty(subItem.finalBalQty)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                      </React.Fragment>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-900 text-white font-bold text-xs border-t-2 border-slate-700">
                    <td colSpan={viewMode === 'loa' ? 4 : viewMode === 'item' ? 2 : 1} className="p-3.5 uppercase tracking-wider text-slate-200">
                      Total Summary
                    </td>
                    <td className="p-3.5 text-right font-mono text-emerald-300">
                      {formatQty(totals.jmcDone)}
                    </td>
                    <td className="p-3.5 text-right font-mono text-purple-300">
                      {formatQty(totals.wipConsumed)}
                    </td>
                    <td className="p-3.5 text-right font-mono text-purple-300">
                      {formatQty(totals.wipRequired)}
                    </td>
                    <td className="p-3.5 text-right font-mono text-purple-200">
                      {formatQty(totals.totalWip)}
                    </td>
                    <td className="p-3.5 text-right font-mono text-indigo-300">
                      {formatQty(totals.totalIwipJmc)}
                    </td>
                    <td className="p-3.5 text-right font-mono text-blue-300">
                      {formatQty(totals.totalIssued)}
                    </td>
                    <td className="p-3.5 text-right font-mono text-amber-300">
                      {formatQty(totals.totalReturned)}
                    </td>
                    <td className="p-3.5 text-right font-mono text-indigo-200">
                      {formatQty(totals.todayTotalBalance)}
                    </td>
                    <td className="p-3.5 text-right font-mono text-blue-200">
                      {formatQty(totals.todayTotalBalance - totals.jmcDone - totals.wipConsumed)}
                    </td>
                    <td className="p-3.5 text-right font-mono text-amber-200">
                      {formatQty(totals.finalBalQty)}
                    </td>
                    <td className="p-3.5"></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        ) : rawItems.length > 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-xs">
            <Filter className="w-10 h-10 text-slate-300 mx-auto mb-3" />
            <h3 className="text-base font-bold text-slate-800">No items match filter</h3>
            <p className="text-xs text-slate-500 mt-1">Try clearing your search query or unchecking "Hide zero balance items"</p>
            <button
              onClick={() => { setSearchQuery(''); setHideZero(false); }}
              className="mt-4 px-4 py-1.5 text-xs font-semibold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 rounded-lg transition-all cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-xs">
            <div className="w-16 h-16 bg-indigo-50 border border-indigo-100 text-indigo-600 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-2xs">
              <Building2 className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Select Contractor to Generate Report</h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto mt-1.5 leading-relaxed">
              Choose a contractor from the dropdown above and click <strong className="text-indigo-600 font-semibold">"Generate Summary"</strong> to load their site reconciliation, store issue, and return details.
            </p>
          </div>
        )}

      </div>
    </div>
  );
}

