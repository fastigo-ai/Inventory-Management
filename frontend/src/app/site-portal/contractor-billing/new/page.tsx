'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { ArrowLeft, Save, Loader2, Plus, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/shared/api/axios';
import { createContractorInvoice } from '@/features/contractor-billing/api/contractor-billing.api';
import { getItems } from '@/features/items/api/items.api';

import { useAuthStore } from '@/shared/store/auth.store';
import Select from 'react-select';

const STAGES = ['10%', '20%', '25%', '30%', '50%', '60%', '70%', '75%', '90%', '100%', 'Advance', 'Amount', 'Adhoc'];
import NewErectionBillForm from './NewErectionBillForm';

export default function NewContractorBill() {
  const router = useRouter();
  const { user } = useAuthStore();
  const [loading, setLoading] = useState(false);

  // Form State
  const [contractorId, setContractorId] = useState('');
  const [selectedJmcIds, setSelectedJmcIds] = useState<string[]>([]);
  const [selectedDrawingNos, setSelectedDrawingNos] = useState<string[]>([]);
  const selectedJmcId = selectedJmcIds[0] || '';
  const [selectedWorkOrderId, setSelectedWorkOrderId] = useState('');
  const [availableWorkOrders, setAvailableWorkOrders] = useState<any[]>([]);
  const [stage, setStage] = useState('');
  const [billingCategory, setBillingCategory] = useState<'Contractor Bill' | 'Erection Bill'>('Contractor Bill');
  const [globalCategory, setGlobalCategory] = useState('JMC Done');
  const [linkedErectionBillId, setLinkedErectionBillId] = useState('');
  const [jmcDocUrl, setJmcDocUrl] = useState('');
  const [signedBillDocUrl, setSignedBillDocUrl] = useState('');
  const [drawingNumber, setDrawingNumber] = useState('');
  const [supplyRaBillNo, setSupplyRaBillNo] = useState('');
  const [mhrovId, setMhrovId] = useState('');
  const [availableMhrovs, setAvailableMhrovs] = useState<any[]>([]);
  // Items
  const [lineItems, setLineItems] = useState<any[]>([]);

  // Metadata Options
  const [contractors, setContractors] = useState<any[]>([]);
  const [availableJmcs, setAvailableJmcs] = useState<any[]>([]);
  const [contractorInvoices, setContractorInvoices] = useState<any[]>([]);
  const [woItemMap, setWoItemMap] = useState<Record<string, { woQty: number, rate: number }>>({});
  const [availableItems, setAvailableItems] = useState<any[]>([]);

  // Combine global items with JMC specific items
  const combinedItems = useMemo(() => {
    const allItemsMap = new Map<string, any>();
    
    availableItems.forEach((i: any) => allItemsMap.set(String(i._id), i));
    
    if (selectedJmcIds.length > 0) {
      const jmcs = availableJmcs.filter(j => selectedJmcIds.includes(String(j._id)));
      jmcs.forEach(jmc => {
        if (jmc && jmc.items) {
          jmc.items.forEach((it: any) => {
            const tc = String(it.tempCode || '').trim();
            const loaNo = String(it.loaSrNo || it.loaSerialNo || '').trim();
            const act = String(it.activity || '').trim();
            const desc = String(it.description || '').trim();
            if (!it.itemId && !tc && !loaNo && !act && !desc) return;

            if (it.itemId && typeof it.itemId === 'object') {
              if (!allItemsMap.has(String(it.itemId._id))) {
                allItemsMap.set(String(it.itemId._id), it.itemId);
              }
            } else if (it.itemId && typeof it.itemId === 'string') {
              if (!allItemsMap.has(it.itemId)) {
                allItemsMap.set(it.itemId, {
                  _id: it.itemId,
                  itemName: desc,
                  activity: act,
                  dynamicData: {
                    itemName: desc,
                    tempCode: tc,
                    loaSrNo: loaNo,
                    activity: act,
                    unit: it.unit || ''
                  }
                });
              }
            } else {
              const matchedMaster = availableItems.find((ai: any) => {
                const aiLoa = String(ai.dynamicData?.loaSrNo || ai.dynamicData?.loaSerialNo || ai.dynamicData?.sku || '').trim();
                const aiTc = String(ai.dynamicData?.tempCode || '').trim();
                const aiAct = String(ai.dynamicData?.activity || ai.activity || '').trim();
                if (loaNo && aiLoa && aiLoa === loaNo && (!act || !aiAct || aiAct === act)) return true;
                if (tc && act && aiTc === tc && aiAct === act) return true;
                return false;
              });
              if (!matchedMaster) {
                const synthId = `jmc_${act}___${tc}___${loaNo}`;
                if (!allItemsMap.has(synthId)) {
                  allItemsMap.set(synthId, {
                    _id: synthId,
                    itemName: desc || `Item ${tc || loaNo}`,
                    activity: act,
                    dynamicData: {
                      itemName: desc || `Item ${tc || loaNo}`,
                      tempCode: tc,
                      loaSrNo: loaNo,
                      activity: act,
                      unit: it.unit || ''
                    }
                  });
                }
              }
            }
          });
        }
      });
    }
    
    return Array.from(allItemsMap.values());
  }, [availableItems, availableJmcs, selectedJmcIds]);

  const uniqueActivities = useMemo(() => {
    const activities = new Set<string>();
    
    // Add activities from availableItems
    combinedItems.forEach(ai => {
      const act = ai.dynamicData?.activity || ai.activity;
      if (act) activities.add(act);
    });
    
    // Also explicitly add activities from the currently selected JMC (in case they are missing from availableItems)
    if (selectedJmcIds.length > 0) {
      const jmcs = availableJmcs.filter(j => selectedJmcIds.includes(String(j._id)));
      jmcs.forEach(jmc => {
        if (jmc && jmc.items) {
          jmc.items.forEach((item: any) => {
            const act = item.activity || (typeof item.itemId === 'object' ? item.itemId.dynamicData?.activity : '');
            if (act) activities.add(act);
          });
        }
      });
    }
    
    return Array.from(activities).sort();
  }, [availableItems, selectedJmcIds, availableJmcs, combinedItems]);

  useEffect(() => {
    api.get('/contractors').then(res => {
      const data = res.data?.data;
      let arr: any[] = [];
      if (Array.isArray(data)) {
        arr = data;
      } else if (data && Array.isArray(data.contractors)) {
        arr = data.contractors;
      }
      setContractors(arr);
    }).catch(console.error);
  }, []);

  useEffect(() => {
    api.get("/store/mhrov").then(res => {
      const arr = res.data?.data?.data || res.data?.data || res.data || [];
      const mhrovs = Array.isArray(arr) ? arr : (arr.mhrovs && Array.isArray(arr.mhrovs) ? arr.mhrovs : []);
      setAvailableMhrovs(mhrovs);
    }).catch(console.error);
  }, []);

  useEffect(() => {
    if (contractorId) {
      api.get(`/jmc?contractorId=${contractorId}`).then(res => {
        const arr = res.data?.data?.data || res.data?.data || res.data || [];
        const jmcs = Array.isArray(arr) ? arr : (arr.jmcs && Array.isArray(arr.jmcs) ? arr.jmcs : []);
        setAvailableJmcs(jmcs);
      }).catch(console.error);
    } else {
      setAvailableJmcs([]);
      setSelectedJmcIds([]);
    }
  }, [contractorId]);

  
  useEffect(() => {
    if (contractorId) {
      api.get(`/ho-billing/contractor-work-orders?contractorId=${contractorId}`).then(res => {
        const wos = res.data?.data?.data || res.data?.data || res.data || [];
        const wosArray = Array.isArray(wos) ? wos : (wos.workOrders && Array.isArray(wos.workOrders) ? wos.workOrders : []);
        setAvailableWorkOrders(wosArray);
      }).catch(console.error);
    } else {
      setAvailableWorkOrders([]);
    }
  }, [contractorId]);

  useEffect(() => {
    const map: Record<string, { woQty: number, rate: number }> = {};
    if (selectedWorkOrderId) {
      const selectedWo = availableWorkOrders.find(wo => wo._id === selectedWorkOrderId);
      if (selectedWo && (selectedWo.status === 'Approved' || selectedWo.status === 'Site Approved' || selectedWo.status === 'Completed')) {
        (selectedWo.items || []).forEach((item: any) => {
          const itemDrg = String(item.drawingNumber || '').trim();
          if (selectedDrawingNos.length > 0 && itemDrg && !selectedDrawingNos.includes(itemDrg)) {
            return;
          }
          const tc = String(item.tempCode || '').trim();
          const loaNo = String(item.loaSrNo || item.loaSerialNo || '').trim();
          const key = `${tc}_${loaNo}`;
          if (!map[key]) {
            map[key] = { woQty: 0, rate: item.contractorErectionRate || 0 };
          }
          map[key].woQty += (item.woQty || 0);
        });
      }
    }
    setWoItemMap(map);
  }, [selectedWorkOrderId, availableWorkOrders, selectedDrawingNos]);

  const [jmcItemMap, setJmcItemMap] = useState<Record<string, number>>({});

  useEffect(() => {
    const map: Record<string, number> = {};
    availableJmcs.forEach((jmc: any) => {
      // Include any JMC that is selected or active (not rejected/cancelled)
      const isSelected = selectedJmcIds.includes(String(jmc._id));
      const isAllowedStatus = jmc.status !== 'Rejected' && jmc.status !== 'Cancelled';
      if ((isSelected || isAllowedStatus) && jmc.items) {
        if (selectedJmcIds.length > 0 && !isSelected) return;
        
        jmc.items.forEach((item: any) => {
          if (item.itemId || item.tempCode) {
            const tc = String(item.tempCode || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.tempCode || '') : '')).trim();
            const loaNo = String(item.loaSrNo || item.loaSerialNo || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.loaSrNo || item.itemId?.dynamicData?.sku || item.itemId?.loaSrNo || item.itemId?.loaSerialNo || '') : '')).trim();
            const act = String(item.activity || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.activity || '') : '')).trim();
            const q = Number(item.approvedQty) || Number(item.claimedQty) || 0;
            const itemIdStr = String(typeof item.itemId === 'object' ? item.itemId?._id : (item.itemId || '')).trim();
            
            const simpleKey = `${tc}_${loaNo}`;
            const actKey = `${tc}_${loaNo}_${act}`;
            const comboKey = `${act}___${tc}___${loaNo}`;

            if (simpleKey !== '_') {
              map[simpleKey] = (map[simpleKey] || 0) + q;
              if (act) {
                map[actKey] = (map[actKey] || 0) + q;
                map[comboKey] = (map[comboKey] || 0) + q;
              }
            }
            if (itemIdStr) {
              map[itemIdStr] = (map[itemIdStr] || 0) + q;
              if (act) {
                map[`${itemIdStr}_${act}`] = (map[`${itemIdStr}_${act}`] || 0) + q;
              }
            }
          }
        });
      }
    });
    setJmcItemMap(map);
  }, [availableJmcs, selectedJmcIds]);

  const [prevBilledJmcMap, setPrevBilledJmcMap] = useState<Record<string, number>>({});

  useEffect(() => {
    if (contractorId) {
      api.get(`/contractor-billing/invoices?contractorId=${contractorId}`).then(res => {
        const arr = res.data?.data?.data || res.data?.data || res.data || [];
        const invoices = Array.isArray(arr) ? arr : (arr.invoices && Array.isArray(arr.invoices) ? arr.invoices : []);
        setContractorInvoices(invoices);
      }).catch(console.error);
    } else {
      setContractorInvoices([]);
      setPrevBilledJmcMap({});
    }
  }, [contractorId]);

  useEffect(() => {
    const map: Record<string, number> = {};
    contractorInvoices.forEach((inv: any) => {
      if (inv.status === 'Rejected' || inv.status === 'Cancelled' || !inv.lineItems) return;
      if (selectedJmcIds.length > 0) {
        const invJmcIds = [
          ...(Array.isArray(inv.jmcIds) ? inv.jmcIds.map((id: any) => String(id?._id || id)) : []),
          ...(inv.jmcId ? [String(inv.jmcId?._id || inv.jmcId)] : [])
        ];
        if (!invJmcIds.some(id => selectedJmcIds.includes(id))) return;
      }
      inv.lineItems.forEach((item: any) => {
        const tc = String(item.tempCode || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.tempCode || '') : '')).trim();
        const loaNo = String(item.loaSrNo || item.loaSerialNo || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.loaSrNo || item.itemId?.dynamicData?.sku || item.itemId?.loaSrNo || item.itemId?.loaSerialNo || '') : '')).trim();
        const act = String(item.activity || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.activity || '') : '')).trim();
        const q = Number(item.erectedQty !== undefined && item.erectedQty !== null ? item.erectedQty : item.jmcDoneQty) || 0;
        const itemIdStr = String(typeof item.itemId === 'object' ? item.itemId?._id : (item.itemId || '')).trim();
        
        const simpleKey = `${tc}_${loaNo}`;
        const actKey = `${tc}_${loaNo}_${act}`;
        const comboKey = `${act}___${tc}___${loaNo}`;

        if (simpleKey !== '_') {
          map[simpleKey] = (map[simpleKey] || 0) + q;
          if (act) {
            map[actKey] = (map[actKey] || 0) + q;
            map[comboKey] = (map[comboKey] || 0) + q;
          }
        }
        if (itemIdStr) {
          map[itemIdStr] = (map[itemIdStr] || 0) + q;
          if (act) {
            map[`${itemIdStr}_${act}`] = (map[`${itemIdStr}_${act}`] || 0) + q;
          }
        }
      });
    });
    setPrevBilledJmcMap(map);
  }, [contractorInvoices, selectedJmcIds]);

  const getAvailableJmcQty = (item: any) => {
    const tc = String(item.tempCode || (typeof item.itemId === 'object' ? item.itemId?.dynamicData?.tempCode : '') || '').trim();
    const loaNo = String(item.loaSerialNo || item.loaSrNo || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.loaSrNo || item.itemId?.dynamicData?.sku) : '') || '').trim();
    const act = String(item.activity || (typeof item.itemId === 'object' ? item.itemId?.dynamicData?.activity : '') || '').trim();
    const idStr = String(typeof item.itemId === 'object' ? item.itemId?._id : (item.itemId || '')).trim();

    const keys = [
      `${act}___${tc}___${loaNo}`,
      `${tc}_${loaNo}_${act}`,
      idStr && act ? `${idStr}_${act}` : '',
      `${tc}_${loaNo}`,
      idStr
    ].filter(Boolean);

    let totalJmc = 0;
    for (const k of keys) {
      if (jmcItemMap[k] !== undefined) {
        totalJmc = jmcItemMap[k];
        break;
      }
    }

    let billed = 0;
    for (const k of keys) {
      if (prevBilledJmcMap[k] !== undefined) {
        billed = prevBilledJmcMap[k];
        break;
      }
    }

    return Math.max(0, totalJmc - billed);
  };

  useEffect(() => {
    let pkg = user?.assignedPackage;
    let cir = user?.assignedCircle;

    if (pkg && cir) {
      getItems({ 
        filters: { 
          package: pkg, 
          circle: cir 
        }, 
        limit: 50000 
      }).then(res => {
        const fetchedItems = res?.items || res?.data?.items || (Array.isArray(res) ? res : res.data) || [];
        setAvailableItems(fetchedItems);
      });
    } else {
      setAvailableItems([]);
    }
  }, [user]);

  // Auto-populate line items when a JMC is selected
  useEffect(() => {
    if (selectedJmcIds.length > 0 && billingCategory === 'Contractor Bill') {
      const jmcs = availableJmcs.filter(j => selectedJmcIds.includes(String(j._id)));
      
      const combinedJmcItemsMap = new Map<string, any>();
      jmcs.forEach(jmc => {
        if (jmc.items) {
          jmc.items.forEach((item: any) => {
            const tc = String(item.tempCode || (typeof item.itemId === 'object' ? item.itemId?.dynamicData?.tempCode : '') || '').trim();
            const loaNo = String(item.loaSrNo || item.loaSerialNo || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.loaSrNo || item.itemId?.dynamicData?.sku) : '') || '').trim();
            const act = String(item.activity || (typeof item.itemId === 'object' ? item.itemId?.dynamicData?.activity : '') || '').trim();
            const q = Number(item.approvedQty) > 0 ? Number(item.approvedQty) : Number(item.claimedQty || 0);
            if (!item.itemId && !tc && !loaNo && !act && !item.description && q === 0) return;

            const key = `${act}___${tc}___${loaNo}`;

            if (!combinedJmcItemsMap.has(key)) {
              combinedJmcItemsMap.set(key, { 
                ...item, 
                activity: act,
                tempCode: tc,
                loaSerialNo: loaNo,
                loaSrNo: loaNo,
                _sourceJmcNos: jmc.jmcNumber ? [jmc.jmcNumber] : [],
                _totalClaimed: q
              });
            } else {
              const existing = combinedJmcItemsMap.get(key);
              existing._totalClaimed = (existing._totalClaimed || 0) + q;
              if (jmc.jmcNumber && !existing._sourceJmcNos.includes(jmc.jmcNumber)) {
                existing._sourceJmcNos.push(jmc.jmcNumber);
              }
            }
          });
        }
      });
      
      if (combinedJmcItemsMap.size > 0) {
        // Reorder by activity so all items of the same activity appear together
        const sortedItems = Array.from(combinedJmcItemsMap.values()).sort((a, b) => {
          const actA = a.activity || '';
          const actB = b.activity || '';
          if (actA !== actB) return actA.localeCompare(actB);
          const tcA = Number(a.tempCode) || 0;
          const tcB = Number(b.tempCode) || 0;
          return tcA - tcB;
        });

        const newItems = sortedItems.map((item: any) => {
          const tc = item.tempCode;
          const loaNo = item.loaSerialNo;
          const simpleKey = `${tc}_${loaNo}`;
          
          const maxQty = getAvailableJmcQty(item);
          const displayQty = Number(maxQty.toFixed(4));
          
          const act = item.activity;
          const itemName = item.description || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.itemName || item.itemId?.dynamicData?.description || item.itemId?.itemName) : '');
          
          // Contractor Bill MUST NEVER fetch rate from master item erection rate or boq rate!
          const woRate = woItemMap[simpleKey]?.rate;
          const finalRate = typeof woRate === 'number' && woRate > 0 ? woRate : 0;
          
          const rawItemId = typeof item.itemId === 'object' ? item.itemId?._id : item.itemId;
          const matchedMaster = !rawItemId ? availableItems.find((ai: any) => {
            const aiLoa = String(ai.dynamicData?.loaSrNo || ai.dynamicData?.loaSerialNo || ai.dynamicData?.sku || '').trim();
            const aiTc = String(ai.dynamicData?.tempCode || '').trim();
            const aiAct = String(ai.dynamicData?.activity || ai.activity || '').trim();
            if (loaNo && aiLoa && aiLoa === loaNo && (!act || !aiAct || aiAct === act)) return true;
            if (tc && act && aiTc === tc && aiAct === act) return true;
            return false;
          }) : null;
          const resolvedItemId = rawItemId || matchedMaster?._id || `jmc_${act}___${tc}___${loaNo}`;
          
          return {
            itemId: resolvedItemId,
            activity: act || "",
            description: itemName || "",
            rate: finalRate || 0,
            jmcDoneQty: displayQty,
            erectedQty: displayQty,
            gstRate: 18,
            tempCode: tc || "",
            loaSerialNo: loaNo || "",
            loaQty: item.totalLoaQty || 0,
            woQty: woItemMap[simpleKey]?.woQty || 0,
            woAmount: (woItemMap[simpleKey]?.woQty || 0) * (finalRate || 0),
            _sourceJmcNo: item._sourceJmcNos?.join(', ') || ''
          };
        });
        
        setLineItems(newItems);
      }
    } else if (billingCategory === 'Contractor Bill' && selectedJmcIds.length === 0) {
      if (selectedWorkOrderId) {
        const selectedWo = availableWorkOrders.find(wo => wo._id === selectedWorkOrderId);
        if (selectedWo && selectedWo.items && selectedWo.items.length > 0) {
          const filteredWoItems = selectedWo.items.filter((item: any) => {
            const itemDrg = String(item.drawingNumber || '').trim();
            return selectedDrawingNos.length === 0 || !itemDrg || selectedDrawingNos.includes(itemDrg);
          });
          const newItems = filteredWoItems.map((item: any) => {
            const tc = String(item.tempCode || '').trim();
            const loaNo = String(item.loaSrNo || item.loaSerialNo || '').trim();
            const act = String(item.activity || '').trim();
            const simpleKey = `${tc}_${loaNo}`;
            const rate = Number(item.contractorErectionRate) || woItemMap[simpleKey]?.rate || 0;
            const woQty = Number(item.woQty) || 0;
            const availJmc = getAvailableJmcQty(item);
            return {
              itemId: (typeof item.itemId === 'object' ? item.itemId?._id : item.itemId) || '',
              activity: act,
              description: item.description || item.itemName || '',
              rate,
              jmcDoneQty: availJmc,
              erectedQty: 0,
              gstRate: 18,
              tempCode: tc,
              loaSerialNo: loaNo,
              loaQty: item.circleLoaQty || item.totalPackageLoaQty || 0,
              woQty,
              woAmount: woQty * rate,
              _sourceJmcNo: ''
            };
          });
          setLineItems(newItems);
          return;
        }
      }
      setLineItems([]);
    }
  }, [selectedJmcIds, availableJmcs, billingCategory, jmcItemMap, prevBilledJmcMap, woItemMap, selectedWorkOrderId, availableWorkOrders, selectedDrawingNos, availableItems]);

  const handleAddItem = () => {
    setLineItems([
      ...lineItems,
      {
        itemId: '',
        activity: '',
        description: '',
        rate: 0,
        jmcDoneQty: 0,
        erectedQty: 0,
        gstRate: 18,
        tempCode: '',
        loaSerialNo: '',
        loaQty: 0,
        woQty: 0,
        woAmount: 0
      }
    ]);
  };

  const handleRemoveItem = (index: number) => {
    const newItems = [...lineItems];
    newItems.splice(index, 1);
    setLineItems(newItems);
  };

  const handleItemChange = (index: number, field: string, value: any) => {
    const newItems = [...lineItems];

    if (field === 'jmcDoneQty') {
      const maxQty = getAvailableJmcQty(newItems[index]);
      if (Number(value) > maxQty && maxQty > 0) {
        toast.error(`Cannot exceed available JMC Quantity (${maxQty})`);
        value = maxQty;
      }
      newItems[index].erectedQty = value;
    }

    newItems[index][field] = value;

    const circleKey = user?.assignedCircle ? `${user.assignedCircle.toLowerCase()}LoaQuantity` : 'loaQuantity';

    if (field === 'activity') {
      if (value) {
        // First check if the selected JMCs have items for this activity
        const jmcs = availableJmcs.filter(j => selectedJmcIds.includes(String(j._id)));
        const jmcActivityItemsMap = new Map<string, any>();

        jmcs.forEach(jmc => {
          (jmc.items || []).forEach((item: any) => {
            const act = String(item.activity || (typeof item.itemId === 'object' ? item.itemId?.dynamicData?.activity : '') || '').trim();
            if (act === value) {
              const tc = String(item.tempCode || (typeof item.itemId === 'object' ? item.itemId?.dynamicData?.tempCode : '') || '').trim();
              const loaNo = String(item.loaSrNo || item.loaSerialNo || (typeof item.itemId === 'object' ? (item.itemId?.dynamicData?.loaSrNo || item.itemId?.dynamicData?.sku) : '') || '').trim();
              const key = `${tc}_${loaNo}`;
              const q = Number(item.approvedQty) || Number(item.claimedQty) || 0;

              if (!jmcActivityItemsMap.has(key)) {
                jmcActivityItemsMap.set(key, {
                  ...item,
                  activity: act,
                  tempCode: tc,
                  loaSerialNo: loaNo,
                  _sourceJmcNos: jmc.jmcNumber ? [jmc.jmcNumber] : [],
                  _totalClaimed: q
                });
              } else {
                const ex = jmcActivityItemsMap.get(key);
                ex._totalClaimed = (ex._totalClaimed || 0) + q;
                if (jmc.jmcNumber && !ex._sourceJmcNos.includes(jmc.jmcNumber)) {
                  ex._sourceJmcNos.push(jmc.jmcNumber);
                }
              }
            }
          });
        });

        if (jmcActivityItemsMap.size > 0) {
          const actItems = Array.from(jmcActivityItemsMap.values());
          const first = actItems[0];
          const firstSimpleKey = `${first.tempCode}_${first.loaSerialNo}`;
          const firstMax = getAvailableJmcQty(first);
          const firstWoRate = woItemMap[firstSimpleKey]?.rate > 0 ? woItemMap[firstSimpleKey].rate : 0;

          newItems[index] = {
            ...newItems[index],
            itemId: typeof first.itemId === 'object' ? first.itemId?._id : first.itemId,
            activity: value,
            description: first.description || (typeof first.itemId === 'object' ? (first.itemId?.dynamicData?.itemName || first.itemId?.dynamicData?.description) : '') || '',
            rate: firstWoRate,
            tempCode: first.tempCode,
            loaSerialNo: first.loaSerialNo,
            loaQty: first.totalLoaQty || 0,
            woQty: woItemMap[firstSimpleKey]?.woQty || 0,
            woAmount: (woItemMap[firstSimpleKey]?.woQty || 0) * firstWoRate,
            jmcDoneQty: Number(firstMax.toFixed(4)),
            erectedQty: Number(firstMax.toFixed(4)),
            _sourceJmcNo: first._sourceJmcNos?.join(', ') || ''
          };

          const additionalRows = actItems.slice(1).map(ai => {
            const simpleKey = `${ai.tempCode}_${ai.loaSerialNo}`;
            const max = getAvailableJmcQty(ai);
            const woRate = woItemMap[simpleKey]?.rate > 0 ? woItemMap[simpleKey].rate : 0;
            return {
              itemId: typeof ai.itemId === 'object' ? ai.itemId?._id : ai.itemId,
              activity: value,
              description: ai.description || (typeof ai.itemId === 'object' ? (ai.itemId?.dynamicData?.itemName || ai.itemId?.dynamicData?.description) : '') || '',
              rate: woRate,
              tempCode: ai.tempCode,
              loaSerialNo: ai.loaSerialNo,
              loaQty: ai.totalLoaQty || 0,
              woQty: woItemMap[simpleKey]?.woQty || 0,
              woAmount: (woItemMap[simpleKey]?.woQty || 0) * woRate,
              jmcDoneQty: Number(max.toFixed(4)),
              erectedQty: Number(max.toFixed(4)),
              gstRate: newItems[index].gstRate || 18,
              _sourceJmcNo: ai._sourceJmcNos?.join(', ') || ''
            };
          });

          newItems.splice(index + 1, 0, ...additionalRows);
        } else {
          // If not in selected JMCs, lookup in combinedItems/availableItems
          const matchingItems = combinedItems.filter(ai => (ai.dynamicData?.activity || ai.activity || '') === value);
          if (matchingItems.length > 0) {
            const first = matchingItems[0];
            const firstTc = String(first.dynamicData?.tempCode || first.tempCode || '').trim();
            const firstLoa = String(first.dynamicData?.loaSrNo || first.dynamicData?.sku || first.loaSrNo || first.loaSerialNo || '').trim();
            const firstSimpleKey = `${firstTc}_${firstLoa}`;
            const firstMax = getAvailableJmcQty({ ...first, tempCode: firstTc, loaSerialNo: firstLoa, activity: value });
            const firstWoRate = woItemMap[firstSimpleKey]?.rate > 0 ? woItemMap[firstSimpleKey].rate : 0;

            newItems[index] = {
              ...newItems[index],
              itemId: first._id,
              activity: value,
              description: first.dynamicData?.itemName || first.dynamicData?.description || first.itemName || '',
              rate: firstWoRate,
              tempCode: firstTc,
              loaSerialNo: firstLoa,
              loaQty: first.dynamicData?.[circleKey] || first.dynamicData?.loaQuantity || 0,
              woQty: woItemMap[firstSimpleKey]?.woQty || 0,
              woAmount: (woItemMap[firstSimpleKey]?.woQty || 0) * firstWoRate,
              jmcDoneQty: Number(firstMax.toFixed(4)),
              erectedQty: Number(firstMax.toFixed(4)),
              _sourceJmcNo: ''
            };

            const additionalRows = matchingItems.slice(1).map(ai => {
              const tc = String(ai.dynamicData?.tempCode || ai.tempCode || '').trim();
              const loaNo = String(ai.dynamicData?.loaSrNo || ai.dynamicData?.sku || ai.loaSrNo || ai.loaSerialNo || '').trim();
              const simpleKey = `${tc}_${loaNo}`;
              const max = getAvailableJmcQty({ ...ai, tempCode: tc, loaSerialNo: loaNo, activity: value });
              const woRate = woItemMap[simpleKey]?.rate > 0 ? woItemMap[simpleKey].rate : 0;
              return {
                itemId: ai._id,
                activity: value,
                description: ai.dynamicData?.itemName || ai.dynamicData?.description || ai.itemName || '',
                rate: woRate,
                tempCode: tc,
                loaSerialNo: loaNo,
                loaQty: ai.dynamicData?.[circleKey] || ai.dynamicData?.loaQuantity || 0,
                woQty: woItemMap[simpleKey]?.woQty || 0,
                woAmount: (woItemMap[simpleKey]?.woQty || 0) * woRate,
                jmcDoneQty: Number(max.toFixed(4)),
                erectedQty: Number(max.toFixed(4)),
                gstRate: newItems[index].gstRate || 18,
                _sourceJmcNo: ''
              };
            });

            newItems.splice(index + 1, 0, ...additionalRows);
          }
        }
      } else {
        newItems[index] = {
          ...newItems[index],
          itemId: '',
          description: '',
          rate: 0,
          tempCode: '',
          loaSerialNo: '',
          loaQty: 0,
          woQty: 0,
          woAmount: 0,
          jmcDoneQty: 0,
          erectedQty: 0,
          _sourceJmcNo: ''
        };
      }
    }

    if (field === 'itemId' && value) {
      const selectedItem = combinedItems.find(i => String(i._id) === String(value)) || availableItems.find(i => String(i._id) === String(value));
      if (selectedItem) {
        const tc = String(selectedItem.dynamicData?.tempCode || selectedItem.tempCode || '').trim();
        const loaNo = String(selectedItem.dynamicData?.loaSrNo || selectedItem.dynamicData?.sku || selectedItem.loaSrNo || selectedItem.loaSerialNo || '').trim();
        const act = selectedItem.dynamicData?.activity || selectedItem.activity || newItems[index].activity || '';
        const simpleKey = `${tc}_${loaNo}`;
        const max = getAvailableJmcQty({ ...selectedItem, tempCode: tc, loaSerialNo: loaNo, activity: act, itemId: selectedItem._id });
        const woRate = woItemMap[simpleKey]?.rate > 0 ? woItemMap[simpleKey].rate : 0;

        newItems[index] = {
          ...newItems[index],
          itemId: selectedItem._id,
          description: selectedItem.dynamicData?.itemName || selectedItem.dynamicData?.description || selectedItem.itemName || '',
          rate: woRate,
          activity: act,
          tempCode: tc,
          loaSerialNo: loaNo,
          loaQty: selectedItem.dynamicData?.[circleKey] || selectedItem.dynamicData?.loaQuantity || 0,
          woQty: woItemMap[simpleKey]?.woQty || 0,
          woAmount: (woItemMap[simpleKey]?.woQty || 0) * woRate,
          jmcDoneQty: Number(max.toFixed(4)),
          erectedQty: Number(max.toFixed(4))
        };
      }
    }
    setLineItems(newItems);
  };

  const handleSubmit = async () => {
    if (!contractorId || !stage) {
      toast.error('Please fill in Contractor and Stage');
      return;
    }
    
    if (!jmcDocUrl || !signedBillDocUrl) {
      toast.error('Please upload JMC Signed Copy and Signed Bill Copy');
      return;
    }

    if (lineItems.length === 0) {
      toast.error('Please add at least one line item');
      return;
    }

    try {
      setLoading(true);
      const isNonPercent = stage === 'Amount' || stage === 'Advance' || stage === 'Adhoc';
      const pct = isNonPercent ? 100 : (parseInt(stage) || 100);

      const payload = {
        contractorId,
        jmcIds: selectedJmcIds.length > 0 ? selectedJmcIds : undefined,
        workOrderId: selectedWorkOrderId || undefined,
        mhrovId: mhrovId || undefined,
        stage,
        jmcDocUrl,
        signedBillDocUrl,
        drawingNumber,
        linkedErectionBillId: linkedErectionBillId || undefined,
        billingCategory,
        lineItems: lineItems.map(item => {
          const qty = Number(item.erectedQty !== undefined && item.erectedQty !== null ? item.erectedQty : item.jmcDoneQty) || 0;
          const rate = Number(item.rate || 0);
          const fullBaseAmount = qty * rate;
          const gstAmount = Number((fullBaseAmount * 0.18).toFixed(2));
          const taxableBase = Number((fullBaseAmount + gstAmount).toFixed(2));
          const stageMultiplier = isNonPercent || pct === 100 ? 1 : (pct / 100);
          const totalAmount = Number((taxableBase * stageMultiplier).toFixed(2));

          return {
            ...item,
            itemId: typeof item.itemId === 'string' && item.itemId.startsWith('jmc_') ? undefined : item.itemId,
            billingCategory: 'JMC Done',
            rate,
            percentageApplied: pct,
            baseAmount: fullBaseAmount,
            gstAmount,
            totalAmount
          };
        })
      };

      await createContractorInvoice(payload);
      toast.success('Contractor Bill submitted successfully!');
      router.push('/site-portal/contractor-billing');
    } catch (error: any) {
      console.error(error);
      toast.error(error.response?.data?.message || 'Failed to submit bill');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 flex items-center">
            <button onClick={() => router.back()} className="mr-4 hover:bg-slate-100 p-2 rounded-full">
              <ArrowLeft className="w-5 h-5" />
            </button>
            Create Contractor Bill
          </h1>
          <p className="text-slate-500 ml-12 text-sm mt-1">Generate a staggered bill with dynamic items.</p>
        </div>
      </div>
      
      <div className="flex gap-4 mb-6 ml-12">
        <label className="flex items-center gap-2 cursor-pointer">
          <input 
            type="radio" 
            name="billingCategory" 
            value="Contractor Bill" 
            checked={billingCategory === 'Contractor Bill'} 
            onChange={(e) => setBillingCategory(e.target.value as 'Contractor Bill')}
            className="w-4 h-4 text-indigo-600"
          />
          <span className="text-slate-700 font-medium">Contractor Bill</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer">
          <input 
            type="radio" 
            name="billingCategory" 
            value="Erection Bill" 
            checked={billingCategory === 'Erection Bill'} 
            onChange={(e) => setBillingCategory(e.target.value as 'Erection Bill')}
            className="w-4 h-4 text-indigo-600"
          />
          <span className="text-slate-700 font-medium">Erection Bill (Multi-Contractor)</span>
        </label>
      </div>

      {billingCategory === 'Erection Bill' ? (
        <NewErectionBillForm onBack={() => router.back()} />
      ) : (
      <>

      <Card>
        <CardHeader>
          <CardTitle>Billing Context</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid grid-cols-2 gap-6">
            <div className="space-y-2">
              <Label>Contractor <span className="text-red-500">*</span></Label>
              <select
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                value={contractorId}
                onChange={(e) => setContractorId(e.target.value)}
              >
                <option value="">Select Contractor</option>
                {contractors.map(c => (
                  <option key={c._id} value={c._id}>
                    {c.dynamicData?.displayName || c.name || c.vendorName || 'Unknown Contractor'}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <Label>Drawing No (Multi-Select)</Label>
              <Select
                isMulti
                placeholder="Select Drawing No(s)..."
                options={Array.from(new Set([
                  ...availableJmcs.map(j => String(j.drawingNo || '').trim()).filter(Boolean),
                  ...(availableWorkOrders.find(wo => wo._id === selectedWorkOrderId)?.drawings || [])
                    .map((d: any) => String(d.drawingNumber || '').trim())
                    .filter(Boolean)
                ])).sort().map(dn => ({ value: dn, label: dn }))}
                value={selectedDrawingNos.map(dn => ({ value: dn, label: dn }))}
                onChange={(selected) => {
                  const vals = selected ? selected.map((s: any) => s.value) : [];
                  setSelectedDrawingNos(vals);
                  setDrawingNumber(vals.join(', '));
                  if (vals.length > 0) {
                    const matchingJmcIds = availableJmcs
                      .filter(j => vals.includes(String(j.drawingNo || '').trim()))
                      .map(j => String(j._id));
                    setSelectedJmcIds(matchingJmcIds);
                  } else {
                    setSelectedJmcIds([]);
                  }
                }}
                isDisabled={!contractorId}
                className="text-sm"
                maxMenuHeight={220}
                menuPortalTarget={typeof document !== 'undefined' ? document.body : null}
                menuPosition="fixed"
                styles={{
                  menu: base => ({ ...base, zIndex: 9999 }),
                  menuPortal: base => ({ ...base, zIndex: 9999 }),
                  menuList: base => ({ ...base, maxHeight: 220, overflowY: 'auto' })
                }}
              />
            </div>

            <div className="space-y-2">
              <Label>JMC Reference</Label>
              <Select
                isMulti
                options={availableJmcs.map(jmc => ({ value: jmc._id, label: jmc.jmcNumber || 'Unknown JMC' }))}
                value={selectedJmcIds.map(id => {
                  const jmc = availableJmcs.find(j => j._id === id);
                  return { value: id, label: jmc ? jmc.jmcNumber : 'Unknown JMC' };
                })}
                onChange={(selected) => setSelectedJmcIds(selected ? selected.map((s: any) => s.value) : [])}
                isDisabled={!contractorId}
                className="text-sm"
                maxMenuHeight={220}
                menuPortalTarget={typeof document !== 'undefined' ? document.body : null}
                menuPosition="fixed"
                styles={{
                  menu: base => ({ ...base, zIndex: 9999 }),
                  menuPortal: base => ({ ...base, zIndex: 9999 }),
                  menuList: base => ({ ...base, maxHeight: 220, overflowY: 'auto' })
                }}
              />
            </div>

            <div className="space-y-2">
              <Label>Work Order</Label>
              <select
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                value={selectedWorkOrderId}
                onChange={(e) => setSelectedWorkOrderId(e.target.value)}
                disabled={!contractorId}
              >
                <option value="">Select Work Order</option>
                {availableWorkOrders.map(wo => (
                  <option key={wo._id} value={wo._id}>{wo.workOrderNumber || 'Unknown WO'}</option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <Label>Billing Stage <span className="text-red-500">*</span></Label>
              <select
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                value={stage}
                onChange={(e) => setStage(e.target.value)}
              >
                <option value="">Select Billing Stage</option>
                {STAGES.map(s => (
                  <option key={s} value={s}>{s} Payment Stage</option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <Label>Erected RA Bill No.</Label>
              <select
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                value={linkedErectionBillId}
                onChange={(e) => setLinkedErectionBillId(e.target.value)}
                disabled={!contractorId}
              >
                <option value="">Select Erection Bill</option>
                {contractorInvoices.map(inv => (
                  <option key={inv._id} value={inv._id}>{inv.invoiceNumber || 'Unknown Bill'}</option>
                ))}
              </select>
              <p className="text-[10px] text-slate-500">For cross-referencing Erection Bills</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Document Uploads</CardTitle>
          <CardDescription>Mandatory documents required to process this bill.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="space-y-2">
              <Label>JMC Certified Signed Copy & Drawing <span className="text-red-500">*</span></Label>
              <Input
                type="file"
                className="cursor-pointer"
                onChange={(e) => {
                  // Mock upload
                  toast.info('Uploading JMC copy...');
                  setTimeout(() => setJmcDocUrl('https://example.com/jmc-signed.pdf'), 1000);
                }}
              />
              {jmcDocUrl && <p className="text-xs text-green-600 font-medium">Uploaded Successfully</p>}
            </div>
            
            <div className="space-y-2">
              <Label>Signed Bill Copy (Contractor / Site Officials) <span className="text-red-500">*</span></Label>
              <Input
                type="file"
                className="cursor-pointer"
                onChange={(e) => {
                  // Mock upload
                  toast.info('Uploading Signed Bill copy...');
                  setTimeout(() => setSignedBillDocUrl('https://example.com/signed-bill.pdf'), 1000);
                }}
              />
              {signedBillDocUrl && <p className="text-xs text-green-600 font-medium">Uploaded Successfully</p>}
            </div>

            <div className="space-y-2">
              <Label>Drawing Number</Label>
              <Input
                type="text"
                placeholder="Enter Drawing No."
                value={drawingNumber}
                onChange={(e) => setDrawingNumber(e.target.value)}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row justify-between items-center">
          <div>
            <CardTitle>Bill Line Items</CardTitle>
            <CardDescription>Add line items, fill JMC or Erected qty</CardDescription>
          </div>
          <Button onClick={handleAddItem} size="sm" className="bg-indigo-600 hover:bg-indigo-700">
            <Plus className="w-4 h-4 mr-2" /> Add Item
          </Button>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="text-xs text-slate-700 uppercase bg-slate-50 border-b">
                <tr>
                  <th className="px-4 py-3">Activity</th>
                  <th className="px-4 py-3 min-w-[200px]">Item</th>
                  <th className="px-4 py-3 whitespace-nowrap">Temp Code</th>
                  <th className="px-4 py-3 whitespace-nowrap">LOA Sl No</th>
                  <th className="px-4 py-3 whitespace-nowrap">WO Qty</th>
                  <th className="px-4 py-3 whitespace-nowrap">WO Amount</th>
                  <th className="px-4 py-3 min-w-[100px]">Rate</th>
                  {globalCategory === 'JMC Done' && (
                    <>
                      <th className="px-4 py-3 border-x bg-blue-50">JMC Done Qty<br/><span className="text-[10px] text-slate-500 font-normal">{stage ? `${stage} Release` : 'Qty'}</span></th>
                      <th className="px-4 py-3 border-x bg-orange-50">Erected Qty<br/><span className="text-[10px] text-slate-500 font-normal">Editable</span></th>
                    </>
                  )}
                  {globalCategory === 'Erection' && (
                    <th className="px-4 py-3 border-x bg-orange-50">Erected Qty<br/><span className="text-[10px] text-slate-500 font-normal">{stage ? `${stage} Release` : 'Adhoc Release'}</span></th>
                  )}
                  <th className="px-4 py-3 whitespace-nowrap">GST %</th>
                  <th className="px-4 py-3">Amount</th>
                  <th className="px-4 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(lineItems.reduce((acc: Record<string, {item: any, idx: number}[]>, item: any, idx: number) => {
                  const act = item.activity || 'Uncategorized Activity';
                  if (!acc[act]) acc[act] = [];
                  acc[act].push({ item, idx });
                  return acc;
                }, {})).map(([actName, group]) => {
                  const jmcNosSet = new Set<string>();
                  group.forEach(g => {
                    if (g.item._sourceJmcNo) {
                      g.item._sourceJmcNo.split(',').forEach((s: string) => {
                        const trimmed = s.trim();
                        if (trimmed) jmcNosSet.add(trimmed);
                      });
                    }
                  });
                  if (jmcNosSet.size === 0 && selectedJmcIds.length > 0) {
                    availableJmcs.filter(j => selectedJmcIds.includes(String(j._id))).forEach(j => {
                      if (j.items?.some((it: any) => (it.activity || (typeof it.itemId === 'object' && it.itemId?.dynamicData?.activity)) === actName)) {
                        if (j.jmcNumber) jmcNosSet.add(j.jmcNumber);
                      }
                    });
                  }
                  const jmcBannerText = jmcNosSet.size > 0 ? `${actName} | JMC No: ${Array.from(jmcNosSet).join(', ')}` : actName;

                  return (
                    <React.Fragment key={actName}>
                      <tr className="bg-indigo-50/60">
                        <td colSpan={12} className="px-4 py-2.5 text-sm font-semibold text-indigo-900 border-y border-indigo-100">
                          {jmcBannerText}
                        </td>
                      </tr>
                      {group.map(({ item, idx }) => (
                      <tr key={idx} className="border-b hover:bg-slate-50">
                    <td className="p-2">
                      <select
                        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                        value={item.activity}
                        onChange={(e) => handleItemChange(idx, 'activity', e.target.value)}
                      >
                        <option value="">Select Activity</option>
                        {uniqueActivities.map(act => (
                          <option key={act} value={act}>{act}</option>
                        ))}
                      </select>
                    </td>
                    <td className="p-2">
                      <select
                        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                        value={item.itemId || ''}
                        onChange={(e) => handleItemChange(idx, 'itemId', e.target.value)}
                        disabled={!item.activity}
                      >
                        <option value="">{item.activity ? 'Select Item' : 'Select Activity First'}</option>
                        {combinedItems
                          .filter(ai => {
                            const act = ai.dynamicData?.activity || ai.activity || '';
                            return act === item.activity;
                          })
                          .map(ai => {
                            const itemName = ai.dynamicData?.itemName || ai.dynamicData?.description || ai.itemName || 'Unknown Item';
                            return (
                              <option key={ai._id} value={ai._id}>
                                {itemName}
                              </option>
                            );
                          })}
                      </select>
                    </td>
                    <td className="p-2 text-slate-600 font-medium text-xs">
                      {item.tempCode || '-'}
                    </td>
                    <td className="p-2 text-slate-600 font-medium text-xs">
                      {item.loaSerialNo || '-'}
                    </td>
                    <td className="p-2 text-slate-600 font-medium text-xs">
                      {item.woQty || 0}
                    </td>
                    <td className="p-2 text-slate-600 font-medium text-xs">
                      {item.woAmount ? item.woAmount.toLocaleString('en-IN', {maximumFractionDigits:2}) : 0}
                    </td>
                    <td className="p-2">
                      <Input
                        type="number"
                        className="min-w-[100px]"
                        value={item.rate}
                        onChange={e => handleItemChange(idx, 'rate', Number(e.target.value))}
                      />
                    </td>
                    {globalCategory === 'JMC Done' && (
                      <>
                        <td className="p-2 bg-blue-50/30">
                          <div className="flex flex-col gap-1">
                            <Input
                              type="number"
                              step="any"
                              value={item.jmcDoneQty}
                              onChange={e => handleItemChange(idx, 'jmcDoneQty', Number(e.target.value))}
                              disabled={globalCategory !== 'JMC Done'}
                              className={globalCategory !== 'JMC Done' ? 'bg-slate-100' : ''}
                            />
                            {(() => {
                              const max = getAvailableJmcQty(item);
                              return <span className="text-[10px] text-slate-500 font-medium">Max: {max}</span>;
                            })()}
                          </div>
                        </td>
                        <td className="p-2 bg-orange-50/30">
                          <Input
                            type="number"
                            step="any"
                            value={item.erectedQty}
                            onChange={e => handleItemChange(idx, 'erectedQty', Number(e.target.value))}
                          />
                        </td>
                      </>
                    )}
                    {globalCategory === 'Erection' && (
                      <td className="p-2 bg-orange-50/30">
                        <Input
                          type="number"
                          step="any"
                          value={item.erectedQty}
                          onChange={e => handleItemChange(idx, 'erectedQty', Number(e.target.value))}
                        />
                      </td>
                    )}
                    <td className="p-2">
                      <Input
                        type="number"
                        value={18}
                        disabled
                        className="bg-slate-100 text-slate-600 text-center cursor-not-allowed font-medium"
                      />
                    </td>
                    <td className="p-2 font-bold text-slate-800 whitespace-nowrap">
                      {(() => {
                        const isNonPercent = stage === 'Amount' || stage === 'Advance' || stage === 'Adhoc';
                        const stageNum = parseInt(stage);
                        const percentage = isNonPercent ? 100 : (!isNaN(stageNum) ? stageNum : 100);
                        const qty = globalCategory === 'JMC Done' ? Number(item.jmcDoneQty || 0) : Number(item.erectedQty || 0);
                        const fullBaseAmt = (qty > 0 && item.rate > 0) ? (qty * item.rate) : Number(item.baseAmount || 0);
                        
                        // Rule: GST is strictly 18% of the total 100% Base Price
                        const gstRate = 18;
                        const gstAmt = fullBaseAmt * (gstRate / 100);
                        // Rule: Taxable Base = Base Price + GST (100%), Total = Stage % of Taxable Base
                        const taxableBase = fullBaseAmt + gstAmt;
                        const stageMultiplier = percentage / 100;
                        const totalAmt = taxableBase * stageMultiplier;
                        
                        return (
                          <div>
                            <span>₹{totalAmt.toFixed(2)}</span>
                            {!stage && <span className="block text-[10px] text-amber-600 font-normal">(100% Preview)</span>}
                          </div>
                        );
                      })()}
                    </td>
                    <td className="p-2 text-center">
                      <Button variant="ghost" size="icon" onClick={() => handleRemoveItem(idx)}>
                        <Trash2 className="w-4 h-4 text-red-500" />
                      </Button>
                    </td>
                  </tr>
                    ))}
                  </React.Fragment>
                );
              })}
                {lineItems.length === 0 && (
                  <tr>
                    <td colSpan={12} className="p-8 text-center text-slate-500">
                      No items added yet. Click 'Add Item' to start.
                    </td>
                  </tr>
                )}
                {lineItems.length > 0 && (
                  <tr className="bg-indigo-50/50 font-bold border-t-2 border-indigo-100">
                    <td colSpan={10} className="p-4 text-right text-indigo-900 uppercase tracking-wider text-xs">
                      Grand Total ({stage ? `${stage} Stage` : '100% Preview'})
                    </td>
                    <td className="p-4 text-indigo-700 whitespace-nowrap text-lg">
                      ₹{lineItems.reduce((acc, item) => {
                        const isNonPercent = stage === 'Amount' || stage === 'Advance' || stage === 'Adhoc';
                        const stageNum = parseInt(stage);
                        const percentage = isNonPercent ? 100 : (!isNaN(stageNum) ? stageNum : 100);
                        const qty = globalCategory === 'JMC Done' ? Number(item.jmcDoneQty || 0) : Number(item.erectedQty || 0);
                        const fullBaseAmt = (qty > 0 && item.rate > 0) ? (qty * item.rate) : Number(item.baseAmount || 0);
                        const gstRate = item.gstRate !== undefined ? item.gstRate : 18;
                        const gstAmt = fullBaseAmt * (gstRate / 100);
                        const taxableBase = fullBaseAmt + gstAmt;
                        const stageMultiplier = percentage / 100;
                        return acc + (taxableBase * stageMultiplier);
                      }, 0).toFixed(2)}
                    </td>
                    <td></td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Footer sticky action bar */}
      <div className="fixed bottom-0 left-0 right-0 p-4 bg-white border-t border-slate-200 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)] z-10 pl-64">
        <div className="max-w-7xl mx-auto flex justify-end gap-4">
          <Button variant="outline" onClick={() => router.back()}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={loading} className="bg-indigo-600 hover:bg-indigo-700">
            {loading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Save className="w-4 h-4 mr-2" />}
            Submit Bill
          </Button>
        </div>
      </div>
      </>
      )}
    </div>
  );
}
