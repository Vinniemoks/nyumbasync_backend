const mongoose = require('mongoose');

const MaintenanceSchema = new mongoose.Schema({
  property: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Property',
    required: true
  },
  reportedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },

  // Nairobi common issues
  issueType: {
    type: String,
    enum: [
      'plumbing', 'electrical', 
      'structural', 'security',
      'water', 'hvac', 'appliance',
      'pest_control', 'locks_keys', 'other'
    ],
    required: true
  },

  // Swahili-friendly descriptions
  description: {
    type: String,
    maxlength: 2000
  },
  title: { type: String, trim: true, maxlength: 120 },
  ticketNumber: String,
  // The unit it is in, or a part of the building everyone shares.
  unit: String,
  area: { type: String, enum: ['home', 'shared'], default: 'home' },

  // Media attachments
  photos: [String], // Cloudinary URLs

  // Vendor assignment
  assignedVendor: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vendor'
  },
  completionProof: String,
  completedAt: Date,
  cost: { type: Number, min: 0 },
  statusHistory: [{
    _id: false,
    status: String,
    note: String,
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
  }],
  rating: { type: Number, min: 1, max: 5 },
  feedback: { type: String, maxlength: 1000 },

  // SLA tracking (Nairobi standards)
  status: {
    type: String,
    enum: ['reported', 'assigned', 'in_progress', 'completed', 'cancelled'],
    default: 'reported'
  },
  priority: {
    type: String,
    enum: ['emergency', 'high', 'medium', 'low'],
    default: 'medium'
  }
}, { timestamps: true });

// Index for faster queries by location
MaintenanceSchema.index({
  'property.subcounty': 1,
  status: 1,
  priority: 1
});

module.exports = mongoose.model('Maintenance', MaintenanceSchema);
