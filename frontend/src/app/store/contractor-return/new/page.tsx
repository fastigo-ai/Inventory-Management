"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { X, Trash2, PlusCircle, ChevronDown } from "lucide-react";
import Link from "next/link";
import { getContractors, createContractorReturn } from "@/features/contractors/api/contractors.api";
import { getStockSummary } from "@/features/store/api/store.api";
import { getItems } from "@/features/items/api/items.api";
import { useAuthStore } from "@/shared/store/auth.store";
import Select, { StylesConfig } from 'react-select';
import { ItemSelectionModal } from "@/features/store/components/ItemSelectionModal";

const customSelectStyles: StylesConfig<any, false> = {
  control: (base, state) => ({
    ...base,
    minHeight: '36px',
    height: '36px',
    borderRadius: '0.375rem',
    borderColor: state.isFocused ? '#2563eb' : 'transparent',
    backgroundColor: state.isFocused ? '#ffffff' : 'transparent',
    boxShadow: state.isFocused ? '0 0 0 1px #2563eb' : 'none',
    cursor: 'pointer',
    '&:hover': {
      borderColor: state.isFocused ? '#2563eb' : '#cbd5e1',
      backgroundColor: '#ffffff'
    },
    fontSize: '0.875rem',
  }),
  valueContainer: (base) => ({
    ...base,
    padding: '0 8px',
  }),
  singleValue: (base) => ({
    ...base,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    color: '#334155',
  }),
  input: (base) => ({
    ...base,
    margin: '0',
    padding: '0',
    color: '#334155',
  }),
  indicatorsContainer: (base) => ({
    ...base,
    height: '34px',
  }),
  indicatorSeparator: () => ({
    display: 'none',
  }),
  dropdownIndicator: (base) => ({
    ...base,
    padding: '4px',
    color: '#94a3b8',
    '&:hover': { color: '#64748b' }
  }),
  menu: (base) => ({
    ...base,
    borderRadius: '0.5rem',
    boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)',
    border: '1px solid #e2e8f0',
    zIndex: 9999,
    overflow: 'hidden',
    marginTop: '4px'
  }),
  menuPortal: (base) => ({
    ...base,
    zIndex: 9999,
  }),
  option: (base, state) => ({
    ...base,
    fontSize: '0.875rem',
    padding: '8px 12px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    backgroundColor: state.isSelected 
      ? '#eff6ff'
      : state.isFocused 
        ? '#f8fafc'
        : 'white',
    color: state.isSelected ? '#1d4ed8' : '#334155',
    cursor: 'pointer',
    '&:active': {
      backgroundColor: '#dbeafe'
    }
  })
};

export default function StoreContractorReturnNewPage() {
  const router = useRouter();
  const { user } = useAuthStore();
  const circle = user?.assignedCircle || '';
  
  const availableDivisions = (() => {
    switch (circle.toLowerCase()) {
      case 'nahan': return ['Nahan', 'Rajgarh', 'Poanta'];
      case 'solan': return ['Solan', 'Nalagarh', 'Baddhi', 'Parwahoo', 'Arki'];
      default: return [];
    }
  })();
  const [contractors, setContractors] = useState<any[]>([]);
  const [stockSummary, setStockSummary] = useState<any[]>([]);
  const [masterItems, setMasterItems] = useState<any[]>([]);
  
  // Form State
  const [contractorId, setContractorId] = useState("");
  const [contractorFarmName, setContractorFarmName] = useState("");
  const [supervisorEngineer, setSupervisorEngineer] = useState("");
  
  const [demandNo, setDemandNo] = useState("");
  const [demandBookNo, setDemandBookNo] = useState("");
  const [demandDate, setDemandDate] = useState("");
  
  const [division, setDivision] = useState("");
  const [subDivision, setSubDivision] = useState("");
  const [subStation, setSubStation] = useState("");
  const [feeder, setFeeder] = useState("");
  
  const [returnChallanNo, setReturnChallanNo] = useState(`RET-${Math.floor(1000 + Math.random() * 9000)}`);
  const [bookNo, setBookNo] = useState("");
  const [returnChallanDate, setReturnChallanDate] = useState("");
  const [issuedTfsSrNo, setIssuedTfsSrNo] = useState("");
  const [remarks, setRemarks] = useState("");
  
  const [lineItems, setLineItems] = useState<any[]>([{ 
    itemId: "", 
    itemName: "", 
    loaSrNo: "",
    tempCode: "", 
    unit: "Nos",
    hsnCode: "",
    demandQty: 1,
    quantity: 1, // This is Return Qty
    availableQty: 0
  }]);
  
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isItemModalOpen, setIsItemModalOpen] = useState(false);

  useEffect(() => {
    const today = new Date().toISOString().split('T')[0];
    setReturnChallanDate(today);
    getContractors().then(res => setContractors(res.data || []));
    getStockSummary({}).then(res => setStockSummary(res.data || []));
    getItems({ limit: 5000 }).then(res => {
      const list = res?.items || res?.data?.items || (Array.isArray(res) ? res : []);
      setMasterItems(Array.isArray(list) ? list : []);
    }).catch(console.error);
  }, []);

  const findMasterItemByLoa = (loaVal: string) => {
    const clean = String(loaVal || '').trim().toLowerCase();
    if (!clean) return null;
    const circleLower = circle.toLowerCase();
    const matches = masterItems.filter(it => {
      const s1 = String(it.dynamicData?.loaSerialNo || '').trim().toLowerCase();
      const s2 = String(it.dynamicData?.loaSrNo || '').trim().toLowerCase();
      const s3 = String(it.dynamicData?.sku || '').trim().toLowerCase();
      return s1 === clean || s2 === clean || s3 === clean;
    });
    if (matches.length === 0) return null;
    if (circleLower) {
      const circleMatch = matches.find(it => String(it.dynamicData?.circle || '').trim().toLowerCase() === circleLower);
      if (circleMatch) return circleMatch;
    }
    return matches[0];
  };

  const updateLineItem = (index: number, field: string, value: any) => {
    const newItems = [...lineItems];
    
    if (field === "itemId") {
      const selectedStock = stockSummary.find(s => 
        String(s.itemId) === String(value) || 
        (s.tempCode && newItems[index].tempCode && String(s.tempCode).trim() === String(newItems[index].tempCode).trim())
      );
      if (selectedStock) {
        newItems[index].itemId = selectedStock.itemId;
        newItems[index].itemName = selectedStock.description;
        newItems[index].tempCode = selectedStock.tempCode || selectedStock.itemCode || '';
        newItems[index].loaSrNo = selectedStock.loaSrNo || '';
        const masterMatch = findMasterItemByLoa(newItems[index].loaSrNo);
        newItems[index].unit = masterMatch?.dynamicData?.unit || masterMatch?.dynamicData?.uom || selectedStock.unit || 'Nos';
        newItems[index].hsnCode = selectedStock.hsnCode || '';
        newItems[index].availableQty = selectedStock.totalBalanceQty || 0;
      } else {
        newItems[index].itemId = "";
        newItems[index].itemName = "";
        newItems[index].loaSrNo = "";
        newItems[index].unit = "Nos";
        newItems[index].hsnCode = "";
        newItems[index].availableQty = 0;
      }
    } else if (field === "loaSrNo") {
      newItems[index].loaSrNo = value;
      const masterMatch = findMasterItemByLoa(value);
      if (masterMatch) {
        const masterUnit = masterMatch.dynamicData?.unit || masterMatch.dynamicData?.uom || masterMatch.unit;
        if (masterUnit) newItems[index].unit = masterUnit;
        if (!newItems[index].itemId) {
          newItems[index].itemId = masterMatch._id;
          newItems[index].itemName = masterMatch.dynamicData?.name || masterMatch.dynamicData?.description || '';
          newItems[index].tempCode = masterMatch.dynamicData?.tempCode || masterMatch.tempCode || '';
          newItems[index].hsnCode = masterMatch.dynamicData?.hsnCode || masterMatch.hsnCode || '';
        }
      }
    } else {
      newItems[index][field] = value;
    }
    
    setLineItems(newItems);
  };

  const handleAddSelectedItems = (selectedItems: any[]) => {
    const newLineItems = selectedItems.map(item => {
      const itemTempCode = item.dynamicData?.tempCode || item.itemCode || "";
      const stock = stockSummary.find(s => 
        String(s.itemId) === String(item._id) || 
        (s.tempCode && String(s.tempCode).trim() === String(itemTempCode).trim())
      );
      
      console.log('Adding item:', itemTempCode, 'Matched stock:', stock);
      
      return {
        itemId: item._id,
        itemName: item.dynamicData?.name || item.dynamicData?.description || "",
        loaSrNo: item.dynamicData?.sku || item.dynamicData?.loaSrNo || item.dynamicData?.loaSerialNo || "",
        tempCode: itemTempCode,
        unit: item.dynamicData?.unit || item.dynamicData?.uom || item.unit || "Nos",
        hsnCode: item.dynamicData?.hsnCode || item.hsnCode || "",
        quantity: 1,
        availableQty: stock?.totalBalanceQty || 0
      };
    });
    
    // Filter out completely empty rows if they exist
    const filteredCurrent = lineItems.filter(li => li.itemId !== "");
    setLineItems([...filteredCurrent, ...newLineItems]);
  };

  const removeLineItem = (index: number) => {
    const newItems = [...lineItems];
    newItems.splice(index, 1);
    setLineItems(newItems);
  };

  const handleSave = async () => {
    if (!contractorId) {
      alert("Please select a Contractor");
      return;
    }

    // Validate quantities
    for (let i = 0; i < lineItems.length; i++) {
      const item = lineItems[i];
      if (!item.itemId) {
        alert(`Please select an item for row ${i + 1}`);
        return;
      }
      if (item.quantity < 0) {
        alert(`Return Qty cannot be negative for ${item.itemName}`);
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const payload = {
        contractorId,
        location: "Store",
        
        returnChallanNo,
        bookNo,
        returnChallanDate,
        contractorFarmName,
        supervisorEngineer,
        division,
        subDivision,
        subStation,
        feeder,
        issuedTfsSrNo,
        remarks,

        status: "Submitted",
        lineItems: lineItems.map(item => ({
          itemId: item.itemId,
          itemName: item.itemName,
          loaSrNo: item.loaSrNo,
          tempCode: item.tempCode,
          unit: item.unit,
          hsnCode: item.hsnCode,
          quantity: Number(item.quantity)
        }))
      };

      await createContractorReturn(payload);
      router.push('/store/contractor-return');
    } catch (error: any) {
      console.error(error);
      alert(error.response?.data?.message || "Failed to create issue");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex-1 bg-slate-50 min-h-screen">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white z-20">
        <div className="flex items-center gap-3">
          <Link href="/store/contractor-return" className="text-slate-500 hover:text-slate-700">
            <X className="w-5 h-5" />
          </Link>
          <h1 className="text-xl font-semibold text-slate-800">Contractor Return Note</h1>
        </div>
      </div>

      <div className="p-8 max-w-[1200px] mx-auto pb-32 space-y-6">
        
        {/* Return & Contractor Info */}
        <div className="bg-white border border-slate-200 rounded-lg shadow-sm p-6">
          <h2 className="text-sm font-semibold text-blue-700 uppercase tracking-wider mb-4 border-b border-slate-100 pb-2">Return Details & Contractor Info</h2>
          <div className="grid grid-cols-3 gap-6">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Return Challan No. <span className="text-red-500">*</span></label>
              <Input value={returnChallanNo} onChange={(e) => setReturnChallanNo(e.target.value)} className="h-9" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Book No.</label>
              <Input value={bookNo} onChange={(e) => setBookNo(e.target.value)} className="h-9" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Return Challan Date <span className="text-red-500">*</span></label>
              <Input type="date" value={returnChallanDate} onChange={(e) => setReturnChallanDate(e.target.value)} className="h-9" />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Contractor Name <span className="text-red-500">*</span></label>
              <select
                value={contractorId}
                onChange={(e) => setContractorId(e.target.value)}
                className="w-full h-9 rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
              >
                <option value="" disabled>Select a contractor</option>
                {contractors.map(c => (
                  <option key={c._id} value={c._id}>{c.name || c.dynamicData?.displayName || 'Unknown'}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Contractor's Firm/Farm Name</label>
              <Input value={contractorFarmName} onChange={(e) => setContractorFarmName(e.target.value)} className="h-9" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Supervisor / Engineer</label>
              <Input value={supervisorEngineer} onChange={(e) => setSupervisorEngineer(e.target.value)} className="h-9" />
            </div>
          </div>
        </div>

        {/* Location & Division Info */}
        <div className="bg-white border border-slate-200 rounded-lg shadow-sm p-6">
          <h2 className="text-sm font-semibold text-blue-700 uppercase tracking-wider mb-4 border-b border-slate-100 pb-2">Location Information</h2>
          <div className="grid grid-cols-4 gap-6">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Name of Division</label>
              {availableDivisions.length > 0 ? (
                <select
                  value={division}
                  onChange={(e) => setDivision(e.target.value)}
                  className="w-full h-9 rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                >
                  <option value="" disabled>Select Division</option>
                  {availableDivisions.map(d => <option key={d} value={d}>{d}</option>)}
                </select>
              ) : (
                <Input value={division} onChange={(e) => setDivision(e.target.value)} className="h-9" />
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Name of Sub-Division</label>
              <Input value={subDivision} onChange={(e) => setSubDivision(e.target.value)} className="h-9" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Name of Sub-Station</label>
              <Input value={subStation} onChange={(e) => setSubStation(e.target.value)} className="h-9" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Name of Feeder</label>
              <Input value={feeder} onChange={(e) => setFeeder(e.target.value)} className="h-9" />
            </div>
          </div>
        </div>

        {/* Additional Details */}
        <div className="bg-white border border-slate-200 rounded-lg shadow-sm p-6">
          <h2 className="text-sm font-semibold text-blue-700 uppercase tracking-wider mb-4 border-b border-slate-100 pb-2">Additional Details</h2>
          <div className="grid grid-cols-4 gap-6">
            <div className="col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Return TFS Sr No.</label>
              <Input value={issuedTfsSrNo} onChange={(e) => setIssuedTfsSrNo(e.target.value)} className="h-9" placeholder="Transformer Serial Numbers..." />
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Remarks</label>
              <Input value={remarks} onChange={(e) => setRemarks(e.target.value)} className="h-9" />
            </div>
          </div>
        </div>

        {/* Item Table */}
        <div className="bg-white border border-slate-200 rounded-lg shadow-sm">
          <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex justify-between items-center rounded-t-lg">
            <h2 className="text-sm font-semibold text-slate-800">Materials Issued</h2>
          </div>
          <div className="">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-100 border-b border-slate-200 text-slate-600 text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 font-medium w-[5%] text-center">Sr. No.</th>
                  <th className="px-4 py-3 font-medium w-[25%]">Description of Material</th>
                  <th className="px-4 py-3 font-medium w-[15%]">LOA SR. NO.</th>
                  <th className="px-4 py-3 font-medium w-[15%]">Temp Code</th>
                  <th className="px-4 py-3 font-medium w-[15%]">HSN Code</th>
                  <th className="px-4 py-3 font-medium w-[8%]">UNIT</th>
                  <th className="px-4 py-3 font-medium w-[8%] text-center">In Stock</th>
                  <th className="px-4 py-3 font-medium w-[10%] text-center">Return QTY.</th>
                  <th className="px-4 py-3 font-medium w-[6%] text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lineItems.map((item, index) => (
                  <tr key={index} className="hover:bg-slate-50/50">
                    <td className="p-4 align-top text-center text-slate-500 pt-6">
                      {index + 1}
                    </td>
                    <td className="p-4 align-top">
                      <Select
                        options={stockSummary
                          .map(s => ({
                            value: s.itemId,
                            label: s.description || 'N/A'
                          }))
                        }
                        value={
                          item.itemId 
                            ? { value: item.itemId, label: item.itemName || 'N/A' } 
                            : null
                        }
                        onChange={(selectedOption) => updateLineItem(index, 'itemId', selectedOption?.value || "")}
                        menuPortalTarget={typeof document !== 'undefined' ? document.body : null}
                        styles={customSelectStyles}
                        placeholder="Search material..."
                        className="text-sm"
                      />
                    </td>
                    <td className="p-4 align-top">
                      <Input 
                        type="text"
                        value={item.loaSrNo}
                        onChange={(e) => updateLineItem(index, 'loaSrNo', e.target.value)}
                        placeholder="LOA Sr No"
                        className="h-9 w-full text-xs"
                      />
                    </td>
                    <td className="p-4 align-top">
                      <Select
                        options={stockSummary
                          .map(s => ({
                            value: s.itemId,
                            label: s.tempCode || 'N/A'
                          }))
                        }
                        value={
                          item.itemId 
                            ? { value: item.itemId, label: item.tempCode || 'N/A' } 
                            : null
                        }
                        onChange={(selectedOption) => updateLineItem(index, 'itemId', selectedOption?.value || "")}
                        menuPortalTarget={typeof document !== 'undefined' ? document.body : null}
                        styles={customSelectStyles}
                        placeholder="Search code..."
                        className="text-sm font-mono"
                      />
                    </td>
                    <td className="p-4 align-top pt-6 text-slate-700 text-xs">
                      {item.hsnCode || '-'}
                    </td>
                    <td className="p-4 align-top">
                      <select
                        value={item.unit || 'Nos'}
                        onChange={(e) => updateLineItem(index, 'unit', e.target.value)}
                        className="h-9 px-2 rounded-md border border-slate-200 bg-white text-slate-700 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        {Array.from(new Set([item.unit || 'Nos', 'km', 'Km', 'mtr', 'Nos', 'Set', 'Kg', 'Lot'])).map(u => (
                          <option key={u} value={u}>{u}</option>
                        ))}
                      </select>
                    </td>
                    <td className="p-4 align-top pt-6 text-center text-slate-700 font-semibold">
                      {item.availableQty}
                    </td>
                    <td className="p-4 align-top">
                      <Input 
                        type="number"
                        min={0}
                        step="any"
                        value={item.quantity}
                        onChange={(e) => updateLineItem(index, 'quantity', e.target.value)}
                        className={`h-9 w-full text-center font-bold text-blue-700`}
                      />
                    </td>
                    <td className="p-4 align-top text-center pt-5">
                      <button 
                        onClick={() => removeLineItem(index)}
                        className="text-slate-400 hover:text-red-500 transition-colors p-1"
                        title="Remove Item"
                      >
                        <Trash2 className="w-5 h-5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          
          <div className="p-4 border-t border-slate-200 bg-slate-50">
            <button 
              onClick={() => setIsItemModalOpen(true)}
              className="flex items-center gap-2 text-sm font-medium text-blue-600 hover:text-blue-700 transition-colors px-2 py-1"
            >
              <PlusCircle className="w-4 h-4" />
              Add Items from Master List
            </button>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="mt-8 flex justify-end gap-3 pt-4">
          <Link href="/store/contractor-return">
            <Button variant="outline" className="min-w-[100px]">Cancel</Button>
          </Link>
          <Button 
            className="bg-blue-600 hover:bg-blue-700 text-white min-w-[140px]"
            onClick={handleSave}
            disabled={isSubmitting}
          >
            {isSubmitting ? 'Saving...' : 'Save Return'}
          </Button>
        </div>
      </div>
      
      <ItemSelectionModal
        isOpen={isItemModalOpen}
        onClose={() => setIsItemModalOpen(false)}
        onSelectItems={handleAddSelectedItems}
      />
    </div>
  );
}
