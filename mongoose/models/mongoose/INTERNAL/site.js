import mongoose from 'mongoose';
import crypto from 'crypto';
import { CLIENT_TYPES, CONTRACTOR_COUNTS, PARTIES, DOC_STATUSES, DOC_KEYS } from '../../../services/cdmService.js';

// CDM 2015 answers and the status of each document due (cdmService works
// out the role, notifiable status and which documents apply). Edited on
// /site/:uuid/cdm, never through the generic site form.
const cdmDocumentSchema = new mongoose.Schema({
  key: { type: String, enum: DOC_KEYS, required: true },
  status: { type: String, enum: DOC_STATUSES, default: 'To do' },
  date: { type: Date, default: null },
  notes: { type: String, trim: true, maxlength: 300 },
}, { _id: false });

const cdmSchema = new mongoose.Schema({
  clientType: { type: String, enum: [...CLIENT_TYPES, null], default: null },
  contractors: { type: String, enum: [...CONTRACTOR_COUNTS, null], default: null },
  principalContractor: { type: String, enum: [...PARTIES, null], default: null },
  principalContractorName: { type: String, trim: true, maxlength: 120 },
  principalDesignerName: { type: String, trim: true, maxlength: 120 },
  durationDays: { type: Number, min: 0, default: null },
  peakWorkers: { type: Number, min: 0, default: null },
  personDays: { type: Number, min: 0, default: null },
  weDesign: { type: Boolean, default: null },
  f10Reference: { type: String, trim: true, maxlength: 60 },
  f10Date: { type: Date, default: null },
  documents: { type: [cdmDocumentSchema], default: [] },
  notes: { type: String, trim: true, maxlength: 2000 },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  answeredAt: { type: Date, default: null },
}, { _id: false });

// Emergency and welfare details (siteEmergencyService), edited only on
// /site/:uuid/emergency.
const emergencySchema = new mongoose.Schema({
  aeName: { type: String, trim: true, maxlength: 160 },
  aeAddress: { type: String, trim: true, maxlength: 300 },
  accessRoute: { type: String, trim: true, maxlength: 1000 },
  what3words: { type: String, trim: true, maxlength: 80 },
  gridReference: { type: String, trim: true, maxlength: 40 },
  welfareLocation: { type: String, trim: true, maxlength: 500 },
  firstAidLocation: { type: String, trim: true, maxlength: 300 },
  assemblyPoint: { type: String, trim: true, maxlength: 300 },
  notes: { type: String, trim: true, maxlength: 1000 },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  updatedAt: { type: Date, default: null },
}, { _id: false });

const siteSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  quoteId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'quote',
    required: false
  },

  title: {
    type: String,
    required: true
  },

  location: {
    type: String,
    required: true
  },

  startDate: {
    type: Date,
    required: false
  },

  endDate: {
    type: Date,
    required: false
  },

  status: {
    type: String,
    enum: ['Planned', 'In Progress', 'Completed'],
    default: 'Planned'
  },

  notes: {
    type: String
  },

  projectId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'project'
  },
  
  locationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'location'
  },

  // The Site Managers and Supervisors who run this site. A project-scoped
  // job role sees a site's records only while it names them here and
  // isn't Completed (projectScopeService).
  siteManagers: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'user'
  }],

  cdm: { type: cdmSchema, default: undefined },
  emergency: { type: emergencySchema, default: undefined },

}, {
  timestamps: true
});

export default {
  modelName: 'site',
  schema: siteSchema
};
