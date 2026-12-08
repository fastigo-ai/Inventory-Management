import { api } from "@/shared/api/axios";

export interface CreatePurchaseOrderDto {
  vendorName: string;
  location?: string;
  deliveryAddressType?: 'Locations' | 'Customer';
  deliveryAddressId?: string;
  purchaseOrderNumber: string;
  reference?: string;
  date: Date | string;
  deliveryDate?: Date | string;
  paymentTerms?: string;
  poQuantity?: string;
  circle?: string;
  package1?: string;
  package2?: string;
  shipmentPreference?: string;
  warehouseLocation?: string;
  lineItems: Array<{
    itemId?: string;
    itemName: string;
    tempCode?: string;
    account?: string;
    quantity: number;
    rate: number;
  }>;
  notes?: string;
  termsConditions?: string;
  discountPercentage?: number;
  taxType?: 'TDS' | 'TCS';
  taxPercentage?: number;
  adjustment?: number;
  status?: 'Draft' | 'Sent';
}

export const createPurchaseOrder = async (payload: CreatePurchaseOrderDto | FormData) => {
  const isFormData = payload instanceof FormData;
  const response = await api.post('/purchases/orders', payload, {
    headers: isFormData ? { 'Content-Type': 'multipart/form-data' } : undefined,
  });
  return response.data;
};

export const updatePurchaseOrder = async (id: string, payload: CreatePurchaseOrderDto | FormData) => {
  const isFormData = payload instanceof FormData;
  const response = await api.put(`/purchases/orders/${id}`, payload, {
    headers: isFormData ? { 'Content-Type': 'multipart/form-data' } : undefined,
  });
  return response.data;
};

export const getPurchaseOrders = async (params: { vendorName?: string } = {}) => {
  const query = new URLSearchParams();
  if (params.vendorName) query.append('vendorName', params.vendorName);
  const queryString = query.toString();
  const url = queryString ? `/purchases/orders?${queryString}` : '/purchases/orders';
  const response = await api.get(url);
  return response.data;
};

export const getPurchaseOrderById = async (id: string) => {
  const response = await api.get(`/purchases/orders/${id}`);
  return response.data.data;
};

export const deletePurchaseOrder = async (id: string) => {
  const response = await api.delete(`/purchases/orders/${id}`);
  return response.data;
};

export const exportPurchaseOrdersToCsv = async (params: Record<string, any> = {}) => {
  const query = new URLSearchParams();
  
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      if (Array.isArray(value)) {
        value.forEach(v => query.append(key, v));
      } else {
        query.append(key, value.toString());
      }
    }
  });
  
  const queryString = query.toString();
  const url = queryString ? `/purchases/orders/export?${queryString}` : '/purchases/orders/export';

  const response = await api.get(url, { responseType: 'blob' });
  const downloadUrl = window.URL.createObjectURL(new Blob([response.data]));
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.setAttribute('download', 'purchase_orders_export.csv');
  document.body.appendChild(link);
  link.click();
  link.remove();
};

export const importPurchaseOrdersFromCsv = async (file: File) => {
  const formData = new FormData();
  formData.append('file', file);
  const response = await api.post('/purchases/orders/import', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
  return response.data;
};

export const getNextPurchaseOrderNumber = async () => {
  const response = await api.get('/purchases/orders/next-number');
  return response.data;
};

// Purchase Invoices
export interface CreatePurchaseReceiveDto {
  vendorName: string;
  purchaseOrderId?: string;
  purchaseOrderNumber?: string;
  purchaseReceiveNumber: string;
  receiveDate: string | Date;
  diNo?: string;
  diDate?: string | Date;
  packageName?: string;
  package1?: string;
  package2?: string;
  loaSerialNo?: string;
  sku?: string;
  itemName?: string;
  unit?: string;
  quantity?: number;
  lineItems: Array<{
    itemId?: string;
    itemName: string;
    tempCode?: string;
    ordered: number;
    received: number;
    inTransit: number;
    quantityToReceive: number;
  }>;
  notes?: string;
  status?: 'Draft' | 'Received' | 'In Transit';
  billed?: boolean;
}

export interface CreatePurchaseInvoiceDto {
  invoiceNumber: string;
  vendorName: string;
  purchaseOrderId?: string;
  purchaseOrderNumber?: string;
  date: string | Date;
  dueDate?: string | Date;
  lineItems: Array<{
    itemId?: string;
    itemName: string;
    description?: string;
    hsnCode?: string;
    quantity: number;
    rate: number;
    amount: number;
  }>;
  notes?: string;
  termsConditions?: string;
  subTotal: number;
  cgstPercentage?: number;
  sgstPercentage?: number;
  igstPercentage?: number;
  discountPercentage?: number;
  discountAmount?: number;
  taxAmount?: number;
  adjustment?: number;
  total: number;
  amountPaid: number;
  balanceDue: number;
  status: 'Draft' | 'Posted' | 'Cleared' | 'Cancelled';
}

export const createPurchaseInvoice = async (payload: any) => {
  const isFormData = payload instanceof FormData;
  const response = await api.post('/purchases/invoices', payload, {
    headers: isFormData ? { 'Content-Type': 'multipart/form-data' } : undefined,
  });
  return response.data;
};

export const getPurchaseInvoices = async (params: Record<string, any> = {}) => {
  const query = new URLSearchParams();
  
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      if (Array.isArray(value)) {
        value.forEach(v => query.append(key, v));
      } else {
        query.append(key, value.toString());
      }
    }
  });
  
  const queryString = query.toString();
  const url = queryString ? `/purchases/invoices?${queryString}` : '/purchases/invoices';
  
  const response = await api.get(url);
  return response.data;
};

export const getPIItemSummary = async () => {
  const response = await api.get('/purchases/invoices/item-summary');
  return response.data;
};

export const exportPurchaseInvoicesToCsv = async (params: Record<string, any> = {}) => {
  const query = new URLSearchParams();
  
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      if (Array.isArray(value)) {
        value.forEach(v => query.append(key, v));
      } else {
        query.append(key, value.toString());
      }
    }
  });
  
  const queryString = query.toString();
  const url = queryString ? `/purchases/invoices/export?${queryString}` : '/purchases/invoices/export';

  const response = await api.get(url, { responseType: 'blob' });
  const downloadUrl = window.URL.createObjectURL(new Blob([response.data]));
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.setAttribute('download', 'purchase_invoices_export.csv');
  document.body.appendChild(link);
  link.click();
  link.remove();
};

export const importPurchaseInvoicesFromCsv = async (file: File, mode: 'upsert' | 'update_amount_rate' = 'upsert') => {
  const formData = new FormData();
  formData.append('mode', mode);
  formData.append('file', file);
  const response = await api.post('/purchases/invoices/import', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
    timeout: 300000, // 5 minutes for large CSV imports
  });
  return response.data;
};

export const getPurchaseInvoiceById = async (id: string) => {
  const response = await api.get(`/purchases/invoices/${id}`);
  return response.data.data;
};

export const updatePurchaseInvoice = async (id: string, payload: any) => {
  const isFormData = payload instanceof FormData;
  const response = await api.put(`/purchases/invoices/${id}`, payload, {
    headers: isFormData ? { 'Content-Type': 'multipart/form-data' } : undefined,
  });
  return response.data;
};

export const updatePurchaseInvoiceReceiptStatus = async (id: string, receiptStatus: 'Pending Receipt' | 'Received') => {
  const response = await api.put(`/purchases/invoices/${id}/receipt-status`, { receiptStatus });
  return response.data;
};



export const deletePurchaseInvoice = async (id: string) => {
  const response = await api.delete(`/purchases/invoices/${id}`);
  return response.data;
};

export const getNextPurchaseInvoiceNumber = async () => {
  const response = await api.get('/purchases/invoices/next-number');
  return response.data;
};

export const getUniqueVendors = async () => {
  const response = await api.get('/purchases/invoices/vendors');
  return response.data;
};

export const getPurchaseAnalytics = async () => {
  const response = await api.get('/purchases/analytics');
  return response.data;
};
