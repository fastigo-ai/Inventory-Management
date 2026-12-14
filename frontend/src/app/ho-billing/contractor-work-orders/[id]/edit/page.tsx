"use client";

import React, { useState, useEffect } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { Save, ArrowLeft, Plus, X, Search } from 'lucide-react';
import { getContractors } from '@/features/contractors/api/contractors.api';
import { getItems, getEntityMetadata, getItemMetrics } from '@/features/items/api/items.api';
import { updateContractorWorkOrder, getContractorWorkOrderById } from '@/features/contractors/api/contractorWorkOrder.api';
import { toast } from 'sonner';
import { api } from "@/shared/api/axios";

export default function EditContractorWorkOrderPage() {
  const router = useRouter();
  const params = useParams();
  const { id } = params;

  const [packageOptions] = useState([
    "Package 1(S/N)",
    "Package 2(R/R)"
  ]);
  
  const [formData, setFormData] = useState({
    package: '',
    circle: '',
    contractorId: '',
    drawings: [{ drawingNumber: '', division: '', subDivision: '', location: '' }],
    remarks: '',
    activities: [] as string[]
  });

  const [availableDivisions, setAvailableDivisions] = useState<string[]>([]);
  const [addDivisionModal, setAddDivisionModal] = useState<{ isOpen: boolean, drawingIdx: number, data: { name: string, package: string, circle: string, subcircle: string } }>({
    isOpen: false,
    drawingIdx: -1,
    data: { name: '', package: '', circle: '', subcircle: '' }
  });

  useEffect(() => {
    if (formData.circle) {
      const packageParam = formData.package ? `&package=${encodeURIComponent(formData.package)}` : '';
      api.get(`/divisions?circle=${formData.circle}${packageParam}`).then(res => {
        if (res.data?.success) {
           setAvailableDivisions(res.data.data.map((d: any) => d.name));
        }
      }).catch(err => console.error(err));
    } else {
      setAvailableDivisions([]);
    }
  }, [formData.circle, formData.package]);

  const [currentActivityInput, setCurrentActivityInput] = useState('');
  const [selectedDrawingForActivity, setSelectedDrawingForActivity] = useState('');

  useEffect(() => {
    const validDrawings = formData.drawings.map(d => d.drawingNumber.trim()).filter(Boolean);
    if (validDrawings.length === 0) {
      if (selectedDrawingForActivity) setSelectedDrawingForActivity('');
    } else if (!validDrawings.includes(selectedDrawingForActivity)) {
      setSelectedDrawingForActivity(validDrawings[0]);
    }
  }, [formData.drawings, selectedDrawingForActivity]);

  const addDrawing = () => {
    setFormData(prev => ({ ...prev, drawings: [...prev.drawings, { drawingNumber: '', division: '', subDivision: '', location: '' }] }));
  };

  const removeDrawing = (index: number) => {
    if (formData.drawings.length === 1) return;
    setFormData(prev => ({ ...prev, drawings: prev.drawings.filter((_, i) => i !== index) }));
  };

  const updateDrawing = (index: number, field: string, value: string) => {
    const newDrawings = [...formData.drawings];
    newDrawings[index] = { ...newDrawings[index], [field]: value };
    setFormData({ ...formData, drawings: newDrawings });
  };

  const submitNewDivision = async () => {
    const { name, package: pkg, circle, subcircle } = addDivisionModal.data;
    if (!name.trim()) return toast.error('Division Name is required');
    try {
      const res = await api.post('/divisions', {
        name: name.trim(),
        package: pkg,
        circle,
        subcircle
      });
      if (res.data?.success) {
        toast.success('Division added successfully');
        setAvailableDivisions(prev => Array.from(new Set([...prev, name.trim()])).sort());
        updateDrawing(addDivisionModal.drawingIdx, 'division', name.trim());
        setAddDivisionModal({ isOpen: false, drawingIdx: -1, data: { name: '', package: '', circle: '', subcircle: '' } });
      } else {
        toast.error(res.data?.message || 'Failed to add division');
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Error adding division');
    }
  };

  const [contractors, setContractors] = useState<any[]>([]);
  const [allActivityStats, setAllActivityStats] = useState<any[]>([]);
  
  const [items, setItems] = useState<any[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoadingItems, setIsLoadingItems] = useState(false);
  const [isLoadingWorkOrder, setIsLoadingWorkOrder] = useState(true);

  const [manualItemSearch, setManualItemSearch] = useState('');
  const [manualItemResults, setManualItemResults] = useState<any[]>([]);
  const [isSearchingManual, setIsSearchingManual] = useState(false);
  const [showManualResults, setShowManualResults] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<{isOpen: boolean, type: 'package' | 'circle', value: string}>({
    isOpen: false,
    type: 'package',
    value: ''
  });
  
  const [activityRatios, setActivityRatios] = useState<Record<string, string>>({});

  useEffect(() => {
    const fetchWO = async () => {
      try {
        setIsLoadingWorkOrder(true);
        const res = await getContractorWorkOrderById(id as string);
        if (res.success && res.data) {
          const wo = res.data;
          setFormData({
            package: wo.package || '',
            circle: wo.circle || '',
            contractorId: wo.contractorId?._id || wo.contractorId || '',
            drawings: wo.drawings && wo.drawings.length > 0 ? wo.drawings : [{ drawingNumber: '', division: '', subDivision: '', location: '' }],
            remarks: wo.remarks || '',
            activities: wo.activities || []
          });
          
          // Group/sort items by activity to prevent interleaved headers
          const sortedItems = [...(wo.items || [])].sort((a, b) => (a.activity || '').localeCompare(b.activity || ''));
          setItems(sortedItems);
        } else {
          toast.error('Failed to fetch work order');
        }
      } catch (error) {
        toast.error('Failed to fetch work order');
      } finally {
        setIsLoadingWorkOrder(false);
      }
    };
    if (id) fetchWO();
  }, [id]);

  // Derive circles based on package
  const availableCircles = formData.package === 'Package 1(S/N)' ? ['Solan', 'Nahan'] :
                           formData.package === 'Package 2(R/R)' ? ['Rampur', 'Rohru'] : [];

  // Fetch unique activities on mount
  useEffect(() => {
    const fetchActivities = async () => {
      try {
        const metrics = await getItemMetrics();
        if (metrics && metrics.circleActivityStats) {
          setAllActivityStats(metrics.circleActivityStats);
        }
      } catch (e) {
        console.error('Failed to load activities', e);
      }
    };
    fetchActivities();
  }, []);

  // Compute available activities based on selected circle
  const activities = React.useMemo(() => {
    if (!formData.circle) return [];
    const relevantStats = allActivityStats.filter((s: any) => s._id?.circle === formData.circle);
    const acts = relevantStats.map((s: any) => s._id?.activity).filter((id: any) => typeof id === 'string' && id.trim() !== '');
    return Array.from(new Set(acts)).sort();
  }, [formData.circle, allActivityStats]);

  // Fetch contractors when circle changes
  useEffect(() => {
    if (formData.circle) {
      getContractors(formData.circle)
        .then(res => setContractors(res.data || []))
        .catch(() => toast.error('Failed to fetch contractors'));
    } else {
      setContractors([]);
      setFormData(prev => ({ ...prev, contractorId: '' }));
    }
  }, [formData.circle]);

  // Remove the auto-fetch useEffect that was based on single activity change
  // We will now fetch manually when "Add" is clicked.
  const handleAddActivity = () => {
    if (!currentActivityInput) {
      toast.error('Please select an activity to add');
      return;
    }
    
    const targetDrawing = selectedDrawingForActivity || formData.drawings[0]?.drawingNumber?.trim() || '';
    const alreadyAddedForDrawing = items.some(
      it => it.activity === currentActivityInput && (it.drawingNumber || '') === targetDrawing
    );
    if (alreadyAddedForDrawing) {
      toast.error(targetDrawing ? `Activity already added for Drawing ${targetDrawing}` : 'Activity already added');
      return;
    }

    setIsLoadingItems(true);
    getItems({ 
      filters: {
        activity: currentActivityInput, 
        circle: formData.circle, 
        package: formData.package
      },
      limit: 50000 
    })
      .then(res => {
        const fetchedItems = res?.items || res?.data?.items || (Array.isArray(res) ? res : []);
        const mappedItems = Array.isArray(fetchedItems) ? fetchedItems.map(item => {
          const isPkg1 = formData.package === 'Package 1(S/N)';
          const totalPackageLoaQty = Number(item.dynamicData?.totalloaqty || item.dynamicData?.totalLoaQty || item.dynamicData?.totalLoaQuantity || 0) || (isPkg1 
            ? (Number(item.dynamicData?.solanloaqty || item.dynamicData?.solanLoaQuantity || item.dynamicData?.solanLoaQty || 0) + Number(item.dynamicData?.nahanloaqty || item.dynamicData?.nahanLoaQuantity || item.dynamicData?.nahanLoaQty || 0))
            : (Number(item.dynamicData?.rampurloaqty || item.dynamicData?.rampurLoaQuantity || item.dynamicData?.rampurLoaQty || 0) + Number(item.dynamicData?.rohruloaqty || item.dynamicData?.rohruLoaQuantity || item.dynamicData?.rohruLoaQty || 0)));

          return {
            itemId: item._id,
            tempCode: item.dynamicData?.tempCode || '',
            activity: item.dynamicData?.activity || '',
            drawingNumber: targetDrawing,
            loaSrNo: item.dynamicData?.sku || item.dynamicData?.loaSrNo || '',
            description: item.dynamicData?.description || item.dynamicData?.name || '',
            unit: item.dynamicData?.unit || '',
            circleLoaQty: formData.circle?.toLowerCase() === 'solan' ? Number(item.dynamicData?.solanloaqty || item.dynamicData?.solanLoaQuantity || item.dynamicData?.solanLoaQty || 0) :
                          formData.circle?.toLowerCase() === 'nahan' ? Number(item.dynamicData?.nahanloaqty || item.dynamicData?.nahanLoaQuantity || item.dynamicData?.nahanLoaQty || 0) :
                          formData.circle?.toLowerCase() === 'rampur' ? Number(item.dynamicData?.rampurloaqty || item.dynamicData?.rampurLoaQuantity || item.dynamicData?.rampurLoaQty || 0) :
                          formData.circle?.toLowerCase() === 'rohru' ? Number(item.dynamicData?.rohruloaqty || item.dynamicData?.rohruLoaQuantity || item.dynamicData?.rohruLoaQty || 0) : 0,
            circleBomQty: formData.circle?.toLowerCase() === 'solan' ? Number(item.dynamicData?.solanbomqty || item.dynamicData?.solanBomQuantity || item.dynamicData?.solanBomQty || 0) :
                          formData.circle?.toLowerCase() === 'nahan' ? Number(item.dynamicData?.nahanbomqty || item.dynamicData?.nahanBomQuantity || item.dynamicData?.nahanBomQty || 0) :
                          formData.circle?.toLowerCase() === 'rampur' ? Number(item.dynamicData?.rampurbomqty || item.dynamicData?.rampurBomQuantity || item.dynamicData?.rampurBomQty || 0) :
                          formData.circle?.toLowerCase() === 'rohru' ? Number(item.dynamicData?.rohrubomqty || item.dynamicData?.rohruBomQuantity || item.dynamicData?.rohruBomQty || 0) : 0,
            totalPackageLoaQty,
            alreadyIssuedQty: 0, // Placeholder
          woQty: 0,
          contractorErectionRate: 0,
            amount: 0,
            gstType: 'Intra', // default
            gstAmount: 0,
            totalAmount: 0
          };
        }) : [];
        
        if (mappedItems.length === 0) {
          toast.info('No items found for this activity');
        } else {
          setItems(prev => {
            const newItems = [...prev, ...mappedItems];
            return newItems.sort((a, b) => {
              const drgCmp = String(a.drawingNumber || '').trim().localeCompare(String(b.drawingNumber || '').trim(), undefined, { numeric: true, sensitivity: 'base' });
              if (drgCmp !== 0) return drgCmp;
              const actCmp = String(a.activity || '').trim().localeCompare(String(b.activity || '').trim(), undefined, { numeric: true, sensitivity: 'base' });
              if (actCmp !== 0) return actCmp;
              return String(a.loaSrNo || '').trim().localeCompare(String(b.loaSrNo || '').trim(), undefined, { numeric: true, sensitivity: 'base' });
            });
          });
          setFormData(prev => ({
            ...prev,
            activities: prev.activities.includes(currentActivityInput) ? prev.activities : [...prev.activities, currentActivityInput]
          }));
          setCurrentActivityInput('');
        }
      })
      .catch(() => toast.error('Failed to fetch items for activity'))
      .finally(() => setIsLoadingItems(false));
  };

  const handleConfirmChange = () => {
    if (confirmDialog.type === 'package') {
      setFormData({ ...formData, package: confirmDialog.value, circle: '', contractorId: '', drawings: [{ drawingNumber: '', division: '', subDivision: '', location: '' }], activities: [] });
    } else {
      setFormData({ ...formData, circle: confirmDialog.value, contractorId: '', drawings: [{ drawingNumber: '', division: '', subDivision: '', location: '' }], activities: [] });
    }
    setItems([]);
    setActivityRatios({});
    setConfirmDialog({ isOpen: false, type: 'package', value: '' });
  };

  const handleRemoveActivity = (activityToRemove: string, drawingNumber?: string) => {
    setItems(prev => {
      const remaining = prev.filter(item => {
        if (item.activity !== activityToRemove) return true;
        if (drawingNumber !== undefined) {
          return (item.drawingNumber || '') !== (drawingNumber || '');
        }
        return false;
      });
      const stillHasActivity = remaining.some(item => item.activity === activityToRemove);
      if (!stillHasActivity) {
        setFormData(fd => ({
          ...fd,
          activities: fd.activities.filter(a => a !== activityToRemove)
        }));
      }
      return remaining;
    });
    setActivityRatios(prev => {
      const newRatios = { ...prev };
      if (drawingNumber !== undefined) {
        delete newRatios[`${drawingNumber || ''}___${activityToRemove}`];
      } else {
        Object.keys(newRatios).forEach(k => {
          if (k === activityToRemove || k.endsWith(`___${activityToRemove}`)) {
            delete newRatios[k];
          }
        });
      }
      return newRatios;
    });
  };

  const handleRatioChange = (activity: string, ratioStr: string, drawingNumber?: string) => {
    const ratioKey = drawingNumber !== undefined ? `${drawingNumber || ''}___${activity}` : activity;
    setActivityRatios(prev => ({ ...prev, [ratioKey]: ratioStr }));
    const ratio = parseFloat(ratioStr);

    const matchesGroup = (i: any) =>
      i.activity === activity && (drawingNumber === undefined || (i.drawingNumber || '') === (drawingNumber || ''));

    setItems(prev => {
      const firstItem = prev.find(matchesGroup);
      const baseLoaQty = firstItem?.totalPackageLoaQty || 1;

      return prev.map(item => {
        if (matchesGroup(item)) {
          if (!ratio || isNaN(ratio) || ratio === 0) {
            const newItem = { ...item, alreadyIssuedQty: 0, woQty: 0, amount: 0, gstAmount: 0, totalAmount: 0 };
            return newItem;
          }
          const calculatedQty = (item.totalPackageLoaQty / baseLoaQty) * ratio;
          const finalQty = Number(calculatedQty.toFixed(3));
          
          const newItem = {
            ...item,
            alreadyIssuedQty: finalQty,
            woQty: finalQty
          };
          
          newItem.amount = finalQty * (Number(newItem.contractorErectionRate) || 0);
          newItem.gstAmount = newItem.amount * 0.18;
          newItem.totalAmount = newItem.amount + newItem.gstAmount;
          
          return newItem;
        }
        return item;
      });
    });
  };

  useEffect(() => {
    if (!manualItemSearch || manualItemSearch.length < 2) {
      setManualItemResults([]);
      setShowManualResults(false);
      return;
    }
    const timer = setTimeout(() => {
      setIsSearchingManual(true);
      getItems({ 
        search: manualItemSearch, 
        filters: {
          circle: formData.circle, 
          package: formData.package
        },
        limit: 10 
      })
        .then(res => {
          const itemsList = res?.items || res?.data?.items || (Array.isArray(res) ? res : []);
          setManualItemResults(Array.isArray(itemsList) ? itemsList : []);
          setShowManualResults(true);
        })
        .finally(() => setIsSearchingManual(false));
    }, 500);
    return () => clearTimeout(timer);
  }, [manualItemSearch]);

  const handleAddManualItem = (item: any) => {
    const isPkg1 = formData.package === 'Package 1(S/N)';
    const totalPackageLoaQty = Number(item.dynamicData?.totalloaqty || item.dynamicData?.totalLoaQty || item.dynamicData?.totalLoaQuantity || 0) || (isPkg1 
      ? (Number(item.dynamicData?.solanloaqty || item.dynamicData?.solanLoaQuantity || item.dynamicData?.solanLoaQty || 0) + Number(item.dynamicData?.nahanloaqty || item.dynamicData?.nahanLoaQuantity || item.dynamicData?.nahanLoaQty || 0))
      : (Number(item.dynamicData?.rampurloaqty || item.dynamicData?.rampurLoaQuantity || item.dynamicData?.rampurLoaQty || 0) + Number(item.dynamicData?.rohruloaqty || item.dynamicData?.rohruLoaQuantity || item.dynamicData?.rohruLoaQty || 0)));

    const mappedItem = {
      itemId: item._id,
      tempCode: item.dynamicData?.tempCode || '',
      activity: 'Manually Added (Misc)',
      drawingNumber: selectedDrawingForActivity || formData.drawings[0]?.drawingNumber?.trim() || '',
      loaSrNo: item.dynamicData?.sku || item.dynamicData?.loaSrNo || '',
      description: item.dynamicData?.description || item.dynamicData?.name || '',
      unit: item.dynamicData?.unit || '',
      circleLoaQty: formData.circle?.toLowerCase() === 'solan' ? Number(item.dynamicData?.solanloaqty || item.dynamicData?.solanLoaQuantity || item.dynamicData?.solanLoaQty || 0) :
                    formData.circle?.toLowerCase() === 'nahan' ? Number(item.dynamicData?.nahanloaqty || item.dynamicData?.nahanLoaQuantity || item.dynamicData?.nahanLoaQty || 0) :
                    formData.circle?.toLowerCase() === 'rampur' ? Number(item.dynamicData?.rampurloaqty || item.dynamicData?.rampurLoaQuantity || item.dynamicData?.rampurLoaQty || 0) :
                    formData.circle?.toLowerCase() === 'rohru' ? Number(item.dynamicData?.rohruloaqty || item.dynamicData?.rohruLoaQuantity || item.dynamicData?.rohruLoaQty || 0) : 0,
      circleBomQty: formData.circle?.toLowerCase() === 'solan' ? Number(item.dynamicData?.solanbomqty || item.dynamicData?.solanBomQuantity || item.dynamicData?.solanBomQty || 0) :
                    formData.circle?.toLowerCase() === 'nahan' ? Number(item.dynamicData?.nahanbomqty || item.dynamicData?.nahanBomQuantity || item.dynamicData?.nahanBomQty || 0) :
                    formData.circle?.toLowerCase() === 'rampur' ? Number(item.dynamicData?.rampurbomqty || item.dynamicData?.rampurBomQuantity || item.dynamicData?.rampurBomQty || 0) :
                    formData.circle?.toLowerCase() === 'rohru' ? Number(item.dynamicData?.rohrubomqty || item.dynamicData?.rohruBomQuantity || item.dynamicData?.rohruBomQty || 0) : 0,
      totalPackageLoaQty,
      alreadyIssuedQty: 0,
      woQty: 0,
      contractorErectionRate: 0,
      amount: 0,
      gstType: 'Intra',
      gstAmount: 0,
      totalAmount: 0
    };
    setItems(prev => {
      const newItems = [...prev, mappedItem];
      return newItems.sort((a, b) => {
        const drgCmp = String(a.drawingNumber || '').trim().localeCompare(String(b.drawingNumber || '').trim(), undefined, { numeric: true, sensitivity: 'base' });
        if (drgCmp !== 0) return drgCmp;
        const actCmp = String(a.activity || '').trim().localeCompare(String(b.activity || '').trim(), undefined, { numeric: true, sensitivity: 'base' });
        if (actCmp !== 0) return actCmp;
        return String(a.loaSrNo || '').trim().localeCompare(String(b.loaSrNo || '').trim(), undefined, { numeric: true, sensitivity: 'base' });
      });
    });
    setManualItemSearch('');
    setShowManualResults(false);
  };

  const updateItem = (index: number, field: string, value: any) => {
    const newItems = [...items];
    const item = { ...newItems[index], [field]: value };

    if (field === 'alreadyIssuedQty') {
      item.woQty = value;
    }

    if (field === 'woQty' || field === 'contractorErectionRate' || field === 'alreadyIssuedQty') {
      item.amount = (Number(item.woQty) || 0) * (Number(item.contractorErectionRate) || 0);
    }
    
    if (field === 'woQty' || field === 'contractorErectionRate' || field === 'gstType' || field === 'alreadyIssuedQty') {
      const amt = item.amount;
      item.gstAmount = amt * 0.18;
      item.totalAmount = amt + item.gstAmount;
    }

    newItems[index] = item;
    setItems(newItems);
  };

  const handleSave = async () => {
    if (!formData.package || !formData.circle || !formData.contractorId || formData.drawings.some(d => !d.drawingNumber) || formData.activities.length === 0) {
      toast.error('Please fill all required fields');
      return;
    }
    if (items.length === 0) {
      toast.error('No items to save');
      return;
    }

    const payload = {
      ...formData,
      totalWoAmount: items.reduce((sum, item) => sum + (item.totalAmount || 0), 0),
      status: 'Approved',
      items
    };

    try {
      setIsSubmitting(true);
      await updateContractorWorkOrder(id as string, payload);
      toast.success('Work Order updated successfully');
      router.push(`/ho-billing/contractor-work-orders/${id}`);
    } catch (e: any) {
      console.error('Update WO Error:', e, e.response?.data);
      toast.error(e.response?.data?.message || 'Failed to update work order');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoadingWorkOrder) {
    return <div className="p-8 text-center text-slate-500">Loading Work Order...</div>;
  }

  return (
    <div className="p-6 pb-24 max-w-7xl mx-auto">
      <div className="flex items-center space-x-4 mb-6">
        <button onClick={() => router.back()} className="p-2 hover:bg-slate-100 rounded-full transition-colors">
          <ArrowLeft className="w-5 h-5 text-slate-600" />
        </button>
        <div>
          <h1 className="text-xl font-bold text-slate-800">Edit Contractor Work Order</h1>
          <p className="text-sm text-slate-500 mt-1">Update the work order details</p>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden mb-6">
        <div className="p-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          
          <div>
            <label className="block text-[13px] font-semibold text-slate-800 mb-1">Package <span className="text-red-500">*</span></label>
            <select
              value={formData.package}
              onChange={(e) => {
                if (formData.activities && formData.activities.length > 0) {
                  setConfirmDialog({ isOpen: true, type: 'package', value: e.target.value });
                  return;
                }
                setFormData({ ...formData, package: e.target.value, circle: '', contractorId: '', drawings: [{ drawingNumber: '', division: '', subDivision: '', location: '' }], activities: [] });
                setItems([]);
                setActivityRatios({});
              }}
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500 bg-white"
            >
              <option value="">Select Package</option>
              {packageOptions.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>

          <div>
            <label className="block text-[13px] font-semibold text-slate-800 mb-1">Circle <span className="text-red-500">*</span></label>
            <select
              value={formData.circle}
              onChange={(e) => {
                if (formData.activities && formData.activities.length > 0) {
                  setConfirmDialog({ isOpen: true, type: 'circle', value: e.target.value });
                  return;
                }
                setFormData({ ...formData, circle: e.target.value, contractorId: '', drawings: [{ drawingNumber: '', division: '', subDivision: '', location: '' }], activities: [] });
                setItems([]);
                setActivityRatios({});
              }}
              disabled={!formData.package}
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500 bg-white disabled:bg-slate-50 disabled:text-slate-500"
            >
              <option value="">Select Circle</option>
              {availableCircles.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>

          <div>
            <label className="block text-[13px] font-semibold text-slate-800 mb-1">Regd Contractor <span className="text-red-500">*</span></label>
            <select
              value={formData.contractorId}
              onChange={(e) => setFormData({ ...formData, contractorId: e.target.value })}
              disabled={!formData.circle}
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500 bg-white disabled:bg-slate-50 disabled:text-slate-500"
            >
              <option value="">Select Contractor...</option>
              {contractors.map(c => (
                <option key={c._id} value={c._id}>
                  {c.dynamicData?.companyName || c.dynamicData?.displayName || 'Unknown Contractor'} {c.location ? `(${c.location})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3">
            <label className="block text-[13px] font-semibold text-slate-800 mb-2">Drawings <span className="text-red-500">*</span></label>
            {formData.drawings.map((drawing, idx) => (
              <div key={idx} className="flex gap-2 mb-2 items-start border border-slate-200 p-3 rounded-md bg-slate-50">
                <div className="flex-1 grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[12px] text-slate-600 mb-1">Drawing Number <span className="text-red-500">*</span></label>
                    <input type="text" value={drawing.drawingNumber} onChange={e => updateDrawing(idx, 'drawingNumber', e.target.value)} placeholder="e.g. DWG-001" className="w-full px-2 py-1.5 text-sm rounded border border-slate-200" required />
                  </div>
                  <div>
                    <label className="block text-[12px] text-slate-600 mb-1">Division</label>
                    <select
                      value={drawing.division}
                      onChange={e => {
                        if (e.target.value === '__add_new__') {
                          setAddDivisionModal({
                            isOpen: true,
                            drawingIdx: idx,
                            data: { name: '', package: formData.package, circle: formData.circle, subcircle: '' }
                          });
                        } else {
                          updateDrawing(idx, 'division', e.target.value);
                        }
                      }}
                      className="w-full px-2 py-1.5 text-sm rounded border border-slate-200 bg-white"
                    >
                      <option value="">Select Division</option>
                      {availableDivisions.map(div => <option key={div} value={div}>{div}</option>)}
                      <option value="__add_new__" className="text-indigo-600 font-medium">+ Add New Division...</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[12px] text-slate-600 mb-1">Sub Division</label>
                    <input type="text" value={drawing.subDivision} onChange={e => updateDrawing(idx, 'subDivision', e.target.value)} placeholder="Sub Div" className="w-full px-2 py-1.5 text-sm rounded border border-slate-200" />
                  </div>
                  <div>
                    <label className="block text-[12px] text-slate-600 mb-1">Location</label>
                    <input type="text" value={drawing.location} onChange={e => updateDrawing(idx, 'location', e.target.value)} placeholder="Location" className="w-full px-2 py-1.5 text-sm rounded border border-slate-200" />
                  </div>
                </div>
                {formData.drawings.length > 1 && (
                  <button type="button" onClick={() => removeDrawing(idx)} className="p-2 text-red-500 hover:bg-red-50 rounded mt-5"><X size={16}/></button>
                )}
              </div>
            ))}
            <button type="button" onClick={addDrawing} className="text-indigo-600 text-[13px] font-medium flex items-center gap-1 mt-1 hover:underline"><Plus size={14} /> Add Another Drawing</button>
          </div>

          <div className="md:col-span-2">
            <label className="block text-[13px] font-semibold text-slate-800 mb-1">Remarks</label>
            <input
              type="text"
              value={formData.remarks}
              onChange={(e) => setFormData({ ...formData, remarks: e.target.value })}
              placeholder="Enter remarks manually"
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500"
            />
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-visible mb-6">
        <div className="p-6 border-b border-slate-200">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="block text-[13px] font-semibold text-slate-800 mb-1">Add Activities <span className="text-red-500">*</span></label>
              <div className="flex gap-2">
                {formData.drawings.some(d => d.drawingNumber.trim()) && (
                  <select
                    value={selectedDrawingForActivity}
                    onChange={(e) => setSelectedDrawingForActivity(e.target.value)}
                    className="w-40 px-2.5 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500 bg-white"
                    title="Target Drawing No for this activity"
                  >
                    {formData.drawings
                      .map(d => d.drawingNumber.trim())
                      .filter(Boolean)
                      .map((dn, idx) => (
                        <option key={`${dn}-${idx}`} value={dn}>Drg: {dn}</option>
                      ))}
                  </select>
                )}
                <div className="relative flex-1">
                  <select
                    value={currentActivityInput}
                    onChange={(e) => setCurrentActivityInput(e.target.value)}
                    disabled={!formData.circle || isLoadingItems}
                    className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500 disabled:bg-slate-50 bg-white"
                  >
                    <option value="">Select an activity...</option>
                    {activities.map((act, i) => (
                      <option key={i} value={act}>{act}</option>
                    ))}
                  </select>
                </div>
                <button
                  onClick={handleAddActivity}
                  disabled={!currentActivityInput || isLoadingItems}
                  className="px-4 py-2 bg-indigo-50 text-indigo-600 rounded-md text-sm font-medium hover:bg-indigo-100 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {isLoadingItems ? 'Adding...' : 'Add Activity'}
                </button>
              </div>

              {formData.activities.length > 0 && (
                <div className="mt-4 flex flex-wrap gap-2">
                  {formData.activities.map((act, i) => (
                    <div key={i} className="flex items-center gap-1 px-3 py-1 bg-slate-100 text-slate-700 rounded-full text-sm border border-slate-200">
                      <span className="max-w-[300px] truncate" title={act}>{act}</span>
                      <button 
                        onClick={() => handleRemoveActivity(act)}
                        className="ml-1 text-slate-400 hover:text-red-500 focus:outline-none transition-colors"
                        title="Remove Activity"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="relative">
              <label className="block text-[13px] font-semibold text-slate-800 mb-1">Add Single Item <span className="text-slate-500 font-normal">(Non-billable / Misc)</span></label>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={manualItemSearch}
                  onChange={(e) => setManualItemSearch(e.target.value)}
                  onFocus={() => { if (manualItemResults.length > 0) setShowManualResults(true); }}
                  placeholder="Search item by description, temp code, LOA..."
                  disabled={!formData.circle}
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500 disabled:bg-slate-50"
                />
              </div>

              {showManualResults && (
                <div className="absolute z-10 w-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-60 overflow-y-auto">
                  {isSearchingManual ? (
                    <div className="p-3 text-sm text-center text-slate-500">Searching...</div>
                  ) : manualItemResults.length > 0 ? (
                    manualItemResults.map((res) => (
                      <div
                        key={res._id}
                        onClick={() => handleAddManualItem(res)}
                        className="px-4 py-2 hover:bg-slate-50 cursor-pointer border-b border-slate-100 last:border-0"
                      >
                        <div className="text-sm font-medium text-slate-800">
                          {res.dynamicData?.description || res.dynamicData?.name || 'Unknown Item'}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 flex gap-3">
                          <span>Temp: {res.dynamicData?.tempCode || 'N/A'}</span>
                          <span>LOA: {res.dynamicData?.sku || res.dynamicData?.loaSrNo || 'N/A'}</span>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="p-3 text-sm text-center text-slate-500">No items found.</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="overflow-auto max-h-[70vh]">
          <table className="w-full whitespace-nowrap">
            <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider font-medium border-b border-slate-200 sticky top-0 z-20 shadow-xs">
              <tr>
                <th className="px-4 py-3 text-left whitespace-nowrap">Temp Code</th>
                <th className="px-4 py-3 text-left">Activity</th>
                <th className="px-4 py-3 text-left whitespace-nowrap">Drawing No</th>
                <th className="px-4 py-3 text-left whitespace-nowrap">LOA Sr No</th>
                <th className="px-4 py-3 text-left max-w-[200px]">Description</th>
                <th className="px-4 py-3 text-left">Unit</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Total LOA Qty</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">{formData.circle || 'Circle'} LOA Qty</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">{formData.circle || 'Circle'} BOM Qty</th>
                <th className="px-4 py-3 text-right text-orange-600 whitespace-nowrap">Issued Qty</th>
                <th className="px-4 py-3 text-right text-indigo-600 whitespace-nowrap">WO Qty</th>
                <th className="px-4 py-3 text-right text-indigo-600">Rate</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3 text-left whitespace-nowrap">GST Type</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Total Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {isLoadingItems ? (
                <tr>
                  <td colSpan={15} className="px-6 py-8 text-center text-slate-500">Loading items...</td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={15} className="px-6 py-8 text-center text-slate-500">Select an activity to view items</td>
                </tr>
              ) : items.map((item, index) => {
                const currentKey = `${item.drawingNumber || ''}___${item.activity}`;
                const prevKey = index > 0 ? `${items[index - 1].drawingNumber || ''}___${items[index - 1].activity}` : '';
                const showActivityHeader = index === 0 || prevKey !== currentKey;
                const drawingOptions = formData.drawings.map(d => d.drawingNumber.trim()).filter(Boolean);

                return (
                  <React.Fragment key={`${item.drawingNumber || ''}-${item.itemId}-${index}`}>
                    {showActivityHeader && (
                      <tr className="bg-slate-100/80 border-y border-slate-200">
                        <td colSpan={9} className="px-4 py-2 text-[13px] font-bold text-slate-700">
                          {item.drawingNumber ? (
                            <>Drawing: <span className="text-emerald-700 mr-2">{item.drawingNumber}</span> | Activity: <span className="text-indigo-700 ml-1">{item.activity}</span></>
                          ) : (
                            <>Activity: <span className="text-indigo-700 ml-1">{item.activity}</span></>
                          )}
                        </td>
                        <td className="px-4 py-2">
                          <input
                            type="number"
                            placeholder="Ratio"
                            value={activityRatios[currentKey] || ''}
                            onChange={(e) => handleRatioChange(item.activity, e.target.value, item.drawingNumber || '')}
                            className="w-20 text-right px-2 py-1 rounded border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                            title="Enter Ratio to divide Total Package LOA Qty"
                          />
                        </td>
                        <td colSpan={4}></td>
                        <td className="px-4 py-2 text-right">
                          <button
                            onClick={() => handleRemoveActivity(item.activity, item.drawingNumber || '')}
                            className="text-slate-400 hover:text-red-500 transition-colors p-1 rounded-md hover:bg-slate-200"
                            title="Remove Activity"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    )}
                    <tr className="hover:bg-slate-50 group">
                      <td className="px-4 py-2.5 text-slate-700">{item.tempCode}</td>
                      <td className="px-4 py-2.5 text-slate-700 truncate max-w-[150px]" title={item.activity}>{item.activity}</td>
                      <td className="px-4 py-2.5">
                        <select
                          value={item.drawingNumber || ''}
                          onChange={(e) => updateItem(index, 'drawingNumber', e.target.value)}
                          className="w-32 px-1.5 py-1 text-xs rounded border border-slate-200 bg-white focus:outline-none focus:border-indigo-500"
                        >
                          <option value="">-- Select --</option>
                          {drawingOptions.map((dn, idx) => (
                            <option key={`${dn}-${idx}`} value={dn}>{dn}</option>
                          ))}
                          {item.drawingNumber && !drawingOptions.includes(item.drawingNumber) && (
                            <option value={item.drawingNumber}>{item.drawingNumber}</option>
                          )}
                        </select>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{item.loaSrNo}</td>
                      <td className="px-4 py-2.5 text-slate-700 truncate max-w-[200px]" title={item.description}>{item.description}</td>
                      <td className="px-4 py-2.5 text-slate-700">{item.unit}</td>
                      <td className="px-4 py-2.5 text-right font-medium text-slate-800">{item.totalPackageLoaQty}</td>
                      <td className="px-4 py-2.5 text-right font-medium text-slate-800">{item.circleLoaQty}</td>
                      <td className="px-4 py-2.5 text-right font-medium text-slate-800">{item.circleBomQty}</td>
                      <td className="px-4 py-2.5">
                        <input
                          type="number"
                          value={item.alreadyIssuedQty || ''}
                          onChange={(e) => updateItem(index, 'alreadyIssuedQty', Number(e.target.value))}
                          className="w-24 text-right px-2 py-1.5 rounded border border-slate-200 focus:outline-none focus:ring-2 focus:ring-orange-500 font-medium text-orange-600 text-sm transition-shadow bg-orange-50"
                        />
                      </td>
                      <td className="px-4 py-2.5">
                        <input
                          type="number"
                          value={item.woQty || ''}
                          onChange={(e) => updateItem(index, 'woQty', Number(e.target.value))}
                          className="w-20 text-right px-2 py-1.5 rounded border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent text-sm transition-shadow"
                        />
                      </td>
                      <td className="px-4 py-2.5">
                        <input
                          type="number"
                          value={item.contractorErectionRate || ''}
                          onChange={(e) => updateItem(index, 'contractorErectionRate', Number(e.target.value))}
                          className="w-24 text-right px-2 py-1.5 rounded border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent text-sm transition-shadow"
                        />
                      </td>
                      <td className="px-4 py-2.5 text-right font-medium text-slate-800">₹{item.amount.toLocaleString()}</td>
                      <td className="px-4 py-2.5">
                        <select
                          value={item.gstType}
                          onChange={(e) => updateItem(index, 'gstType', e.target.value)}
                          className="w-28 px-2 py-1.5 rounded border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs text-slate-700 transition-shadow bg-white"
                        >
                          <option value="Intra">Intra (18%)</option>
                          <option value="Inter">Inter (9+9%)</option>
                        </select>
                      </td>
                      <td className="px-4 py-2.5 text-right font-bold text-indigo-700 bg-indigo-50/30 group-hover:bg-indigo-50/50 transition-colors">
                        ₹{item.totalAmount.toLocaleString()}
                      </td>
                    </tr>
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-slate-200 p-4 flex justify-between items-center z-10 px-6 lg:pl-72">
        <div className="text-lg font-bold text-slate-800">
          Grand Total: ₹{items.reduce((sum, item) => sum + (item.totalAmount || 0), 0).toLocaleString()}
        </div>
        <div className="flex space-x-4">
          <button
            type="button"
            onClick={() => router.back()}
            className="px-6 py-2 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={isSubmitting}
            className="flex items-center space-x-2 bg-indigo-600 text-white px-6 py-2 rounded-lg hover:bg-indigo-700 transition-colors disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>{isSubmitting ? 'Saving...' : 'Save Work Order'}</span>
          </button>
        </div>
      </div>

      {addDivisionModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6">
            <h2 className="text-xl font-bold text-slate-800 mb-4">Add New Division</h2>
            
            <div className="space-y-4">
              <div>
                <label className="block text-[13px] font-semibold text-slate-800 mb-1">Division Name <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  value={addDivisionModal.data.name}
                  onChange={(e) => setAddDivisionModal(prev => ({ ...prev, data: { ...prev.data, name: e.target.value } }))}
                  placeholder="Enter division name"
                  className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-[13px] font-semibold text-slate-800 mb-1">Package</label>
                <select
                  value={addDivisionModal.data.package}
                  onChange={(e) => setAddDivisionModal(prev => ({ ...prev, data: { ...prev.data, package: e.target.value, circle: '', subcircle: '' } }))}
                  className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500 bg-white"
                >
                  <option value="">Select Package (Optional)</option>
                  {packageOptions.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>

              <div>
                <label className="block text-[13px] font-semibold text-slate-800 mb-1">Circle</label>
                <select
                  value={addDivisionModal.data.circle}
                  onChange={(e) => setAddDivisionModal(prev => ({ ...prev, data: { ...prev.data, circle: e.target.value, subcircle: '' } }))}
                  className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500 bg-white"
                >
                  <option value="">Select Circle (Optional)</option>
                  <option value="Solan">Solan</option>
                  <option value="Nahan">Nahan</option>
                  <option value="Rampur">Rampur</option>
                  <option value="Rohru">Rohru</option>
                </select>
              </div>

              {addDivisionModal.data.circle === 'Solan' && (
                <div>
                  <label className="block text-[13px] font-semibold text-slate-800 mb-1">Subcircle</label>
                  <select
                    value={addDivisionModal.data.subcircle}
                    onChange={(e) => setAddDivisionModal(prev => ({ ...prev, data: { ...prev.data, subcircle: e.target.value } }))}
                    className="w-full px-3 py-2 text-sm rounded-md border border-slate-200 focus:outline-none focus:border-indigo-500 bg-white"
                  >
                    <option value="">Select Subcircle (Optional)</option>
                    <option value="Kumarhatti">Kumarhatti</option>
                    <option value="Nalagarh">Nalagarh</option>
                  </select>
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <button
                onClick={() => setAddDivisionModal({ isOpen: false, drawingIdx: -1, data: { name: '', package: '', circle: '', subcircle: '' } })}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={submitNewDivision}
                className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors"
              >
                Save Division
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
