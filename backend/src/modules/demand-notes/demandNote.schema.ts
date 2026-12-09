import mongoose, { Schema, Document } from 'mongoose';

export interface IDemandNoteItem {
  itemId?: mongoose.Types.ObjectId;
  itemName: string;
  itemDescription?: string;
  activity?: string;
  drawingNumber?: string;
  tempCode?: string;
  loaSrNo?: string;
  unit?: string;
  totalPackageLoaQty?: number;
  circleLoaQty?: number;
  circleBomQty?: number;
  loaQty?: number;
  woQty?: number;
  bomQty?: number;
  alreadyIssuedQty?: number;
  contractorErectionRate?: number;
  amount?: number;
  gstType?: string;
  gstAmount?: number;
  totalAmount?: number;
  transferFromOther?: number;
  transferToOther?: number;
  stockBal?: number;
  jmcQty?: number;
  wipQty?: number;
  wipRequiredQty?: number;
  miscellaneousQty?: number;
  demandQty: number;
  balBomQty?: number;
}

export interface IDemandNote extends Document {
  demandNoteNumber: string;
  createdBy: mongoose.Types.ObjectId;
  package: string;
  circle: string;
  contractorName?: string;
  workOrderId?: mongoose.Types.ObjectId;
  division?: string;
  subDivision?: string;
  location?: string;
  subcircle?: string;
  drawingNumber: string;
  drawingNumbers?: string[];
  status: 'Draft' | 'Pending PM Approval' | 'Pending PD Approval' | 'Approved' | 'Rejected' | 'Fulfilled' | 'Revision Required' | 'Cancelled';
  authorizedByEngineer?: string;
  remarks?: string;
  locationDrawingUrl?: string;
  pmApprovedBy?: mongoose.Types.ObjectId;
  pmApprovedAt?: Date;
  pmApprovalRemarks?: string;
  pdApprovedBy?: mongoose.Types.ObjectId;
  pdApprovedAt?: Date;
  rejectedBy?: mongoose.Types.ObjectId;
  rejectedAt?: Date;
  rejectionRemarks?: string;
  revokedBy?: mongoose.Types.ObjectId;
  revokedAt?: Date;
  revocationRemarks?: string;
  cancelledBy?: mongoose.Types.ObjectId;
  cancelledAt?: Date;
  cancellationRemarks?: string;
  items: IDemandNoteItem[];
  createdAt: Date;
  updatedAt: Date;
}

const demandNoteItemSchema = new Schema<IDemandNoteItem>({
  itemId: { type: Schema.Types.ObjectId, ref: 'Item', index: true },
  itemName: { type: String, required: true },
  itemDescription: { type: String },
  activity: { type: String },
  drawingNumber: { type: String },
  tempCode: { type: String },
  loaSrNo: { type: String },
  unit: { type: String },
  totalPackageLoaQty: { type: Number, default: 0 },
  circleLoaQty: { type: Number, default: 0 },
  circleBomQty: { type: Number, default: 0 },
  loaQty: { type: Number, default: 0 },
  woQty: { type: Number, default: 0 },
  bomQty: { type: Number, default: 0 },
  alreadyIssuedQty: { type: Number, default: 0 },
  contractorErectionRate: { type: Number, default: 0 },
  amount: { type: Number, default: 0 },
  gstType: { type: String },
  gstAmount: { type: Number, default: 0 },
  totalAmount: { type: Number, default: 0 },
  transferFromOther: { type: Number, default: 0 },
  transferToOther: { type: Number, default: 0 },
  stockBal: { type: Number, default: 0 },
  jmcQty: { type: Number, default: 0 },
  wipQty: { type: Number, default: 0 },
  wipRequiredQty: { type: Number, default: 0 },
  miscellaneousQty: { type: Number, default: 0 },
  demandQty: { type: Number, required: true, default: 0 },
  balBomQty: { type: Number, default: 0 }
});

const demandNoteSchema = new Schema<IDemandNote>(
  {
    demandNoteNumber: { type: String, required: true, unique: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    package: { type: String, required: true },
    circle: { type: String, required: true },
    contractorName: { type: String, index: true },
    workOrderId: { type: Schema.Types.ObjectId, ref: 'ContractorWorkOrder', index: true },
    division: { type: String },
    subDivision: { type: String },
    location: { type: String },
    subcircle: { type: String },
    drawingNumber: { type: String, required: true },
    drawingNumbers: [{ type: String }],
    status: {
      type: String,
      enum: ['Draft', 'Pending PM Approval', 'Pending PD Approval', 'Approved', 'Rejected', 'Fulfilled', 'Revision Required', 'Cancelled'],
      default: 'Draft',
      index: true
    },
    authorizedByEngineer: { type: String },
    remarks: { type: String },
    locationDrawingUrl: { type: String },
    pmApprovedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    pmApprovedAt: { type: Date },
    pmApprovalRemarks: { type: String },
    pdApprovedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    pdApprovedAt: { type: Date },
    rejectedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    rejectedAt: { type: Date },
    rejectionRemarks: { type: String },
    revokedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    revokedAt: { type: Date },
    revocationRemarks: { type: String },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User' },
    cancelledAt: { type: Date },
    cancellationRemarks: { type: String },
    items: [demandNoteItemSchema],
  },
  { timestamps: true }
);

demandNoteSchema.index({ createdAt: -1 });

export default mongoose.model<IDemandNote>('DemandNote', demandNoteSchema);
