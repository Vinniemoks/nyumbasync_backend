const mongoose = require('mongoose');
const { Schema } = mongoose;

const propertySchema = new Schema({
  // Basic property information
  title: {
    type: String,
    required: [true, 'Property title is required'],
    trim: true,
    maxlength: [100, 'Title cannot exceed 100 characters'],
    match: [/^[\w\s\-.,'()&/#]+$/, 'Title can only contain letters, numbers, spaces and common punctuation']
  },
  description: {
    type: String,
    required: [true, 'Description is required'],
    minlength: [50, 'Description must be at least 50 characters'],
    maxlength: [2000, 'Description cannot exceed 2000 characters']
  },

  // Property type and details
  type: {
    type: String,
    required: true,
    enum: [
      'apartment', 'house', 'studio', 'bedsitter', 'commercial', 'office',
      'Apartment', 'Bedsitter', 'Single Room', 'Maisonette', 'Bungalow',
      'Townhouse', 'Commercial Space', 'Hostel', 'Shared House'
    ],
    index: true
  },
  bedrooms: {
    type: Number,
    required: true,
    min: 0,
    max: 20
  },
  bathrooms: {
    type: Number,
    required: true,
    min: 0,
    max: 20
  },
  squareFootage: {
    type: Number,
    min: 0
  },
  floor: {
    type: Number,
    min: 0,
    max: 100
  },

  // Location details
  address: {
    // Street is optional: many Kenyan properties have no formal street address.
    street: { type: String, trim: true, default: '' },
    area: { type: String, required: true, trim: true, index: true },
    city: { type: String, required: true, trim: true, index: true },
    county: { type: String, required: true, trim: true, default: 'Nairobi' },
    postalCode: { type: String, trim: true },
    coordinates: {
      // No default for `type`: a bare { type: 'Point' } with no coordinates
      // array fails 2dsphere key extraction at insert time, after Mongoose
      // validation has already passed. The pre('validate') hook below keeps
      // this subdocument fully absent unless a [lng, lat] pair is provided.
      type: { type: String, enum: ['Point'] },
      coordinates: {
        type: [Number],
        validate: {
          validator: function(v) {
            if (!v || v.length !== 2) return true;
            return v[0] >= 36.65 && v[0] <= 37.05 && v[1] >= -1.55 && v[1] <= -1.10;
          },
          message: 'Coordinates must be within Nairobi County boundaries'
        }
      }
    }
  },
  subcounty: {
    type: String,
    enum: [
      'Westlands', 'Dagoretti North', 'Dagoretti South',
      'Embakasi East', 'Embakasi West', 'Embakasi Central',
      'Embakasi North', 'Embakasi South', 'Kasarani',
      'Langata', 'Starehe', 'Kamukunji', 'Mathare',
      'Roysambu', 'Ruaraka', 'Makadara'
    ]
  },
  ward: String,

  // Financial information
  rent: {
    amount: {
      type: Number,
      required: [true, 'Monthly rent amount is required'],
      min: [1000, 'Rent cannot be less than KES 1,000'],
      max: [1000000, 'Rent cannot exceed KES 1,000,000'],
      set: v => Math.round(v)
    },
    currency: { type: String, default: 'KES', enum: ['KES', 'USD'] },
    paymentFrequency: { type: String, enum: ['monthly', 'quarterly', 'annually'], default: 'monthly' }
  },
  deposit: {
    type: Number,
    required: true,
    min: 0,
    validate: {
      validator: function(v) {
        // On save `this` is the document; on findByIdAndUpdate (runValidators)
        // it is the query, so take the rent from the update instead.
        let rent = this && this.rent && this.rent.amount;
        if (rent == null && this && typeof this.getUpdate === 'function') {
          const u = this.getUpdate() || {};
          const set = u.$set || u;
          rent = set['rent.amount'] != null ? set['rent.amount'] : (set.rent && set.rent.amount);
        }
        // Without a rent to compare against there is nothing to enforce.
        return rent == null || v <= rent * 3;
      },
      message: 'Deposit cannot exceed 3 months rent'
    }
  },
  serviceCharge: { type: Number, default: 0, min: 0 },

  // Optional service/utilities (water, security, garbage, custom "Other")
  utilities: [{
    name: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 0, set: v => Math.round(v) },
    isMandatory: { type: Boolean, default: false },
    isCustom: { type: Boolean, default: false }
  }],

  // Kenyan Utilities
  waterSource: { type: String, enum: ['county', 'borehole', 'tank', 'well'], default: 'county' },
  waterSchedule: { type: Map, of: String },
  powerBackup: { type: String, enum: ['none', 'generator', 'inverter', 'solar'], default: 'none' },
  internet: { type: Boolean, default: false },

  // Property status and availability
  status: { type: String, enum: ['available', 'occupied', 'maintenance', 'unavailable'], default: 'available', index: true },
  isAvailable: { type: Boolean, default: true },
  furnished: { type: Boolean, default: false },
  petFriendly: { type: Boolean, default: false },
  availableFrom: Date,
  viewingSchedule: [{ day: String, hours: String }],

  // Owner/Manager information
  landlord: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Landlord reference is required'],
    validate: {
      validator: async function(id) {
        const user = await mongoose.model('User').findById(id);
        // Accept the active role or any role the account holds (multi-role users).
        const held = [user && user.role, ...((user && user.roles) || [])];
        return !!user && held.some(r => ['landlord', 'agent', 'manager'].includes(r));
      },
      message: 'Referenced user must be a landlord, agent, or property manager'
    },
    index: true
  },
  manager: { type: Schema.Types.ObjectId, ref: 'User' },
  // The agent actively listing/marketing this property, if any. Distinct
  // from relatedContacts (which tracks Contact-side interactions like
  // viewings) — this is the direct User reference subscription usage
  // counting needs for an agent's "active listings" limit.
  agent: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    validate: {
      validator: async function(id) {
        if (!id) return true;
        const user = await mongoose.model('User').findById(id);
        return user && user.role === 'agent';
      },
      message: 'Referenced user must be an agent'
    }
  },

  // Related Contacts - The "Sync" Magic
  relatedContacts: [{
    contact: { type: Schema.Types.ObjectId, ref: 'Contact' },
    relationship: {
      type: String,
      enum: ['interested', 'viewed', 'offered', 'owner', 'tenant', 'agent']
    },
    date: { type: Date, default: Date.now },
    notes: String
  }],

  // Transaction History
  transactionHistory: [{
    type: Schema.Types.ObjectId,
    ref: 'Transaction'
  }],

  // Investment Analysis Fields
  investment: {
    purchasePrice: Number,
    purchaseDate: Date,
    renovationCosts: Number,
    currentValue: Number,
    projectedRentalIncome: Number,
    actualRentalIncome: Number,
    expenses: {
      propertyTax: Number,
      insurance: Number,
      maintenance: Number,
      utilities: Number,
      management: Number,
      other: Number
    },
    capRate: Number, // Calculated
    cashFlow: Number, // Calculated
    roi: Number, // Calculated
    notes: String
  },

  // Listing Data (for properties on market)
  listing: {
    // Public by default: an available rental should be discoverable unless the
    // landlord explicitly unlists it (matches the create-form default).
    isListed: { type: Boolean, default: true },
    listPrice: Number,
    listDate: Date,
    daysOnMarket: Number,
    mlsNumber: String,
    priceHistory: [{
      price: Number,
      date: { type: Date, default: Date.now },
      reason: String
    }],
    showingInstructions: String,
    lockboxCode: String
  },

  // Property History
  history: [{
    event: {
      type: String,
      enum: ['listed', 'price_change', 'status_change', 'sold', 'rented', 'maintenance', 'inspection', 'other']
    },
    date: { type: Date, default: Date.now },
    description: String,
    amount: Number,
    performedBy: { type: Schema.Types.ObjectId, ref: 'User' }
  }],

  // Number of storeys (ground floor counts as 1). Required for new properties
  // (enforced in the controller so older documents still validate); drives the
  // building sketch. Unit `floor` is 0-based: 0 = ground.
  floors: { type: Number, min: 1, max: 100 },

  // Houses / Units
  houses: [{
    houseNumber: { type: String, required: true, trim: true },
    floor: { type: Number, min: 0, max: 100 },
    number: { type: String, trim: true },   // kept for backward compatibility
    // Unit size/type within a mixed property (a block can hold studios
    // alongside 1-3 bedroom units). Optional for older documents.
    unitType: {
      type: String,
      enum: ['studio', 'bedsitter', '1br', '2br', '3br', '4br', 'other']
    },
    // Per-unit monthly rent; falls back to the property-level rent when unset.
    rent: { type: Number, min: 0, set: v => (v == null ? v : Math.round(v)) },
    lastPayment: { type: Date },
    tenant: { type: Schema.Types.ObjectId, ref: 'User' },
    status: { type: String, enum: ['occupied', 'available', 'maintenance'], default: 'available' }
  }],

  // Current tenant information
  currentTenant: {
    tenantId: { type: Schema.Types.ObjectId, ref: 'User' },
    leaseStart: Date,
    leaseEnd: Date,
    rentDueDate: { type: Number, min: 1, max: 31, default: 1 }
  },

  // Amenities and features
  amenities: [{
    type: String,
    enum: [
      'parking', 'security', 'wifi', 'gym', 'pool', 'garden',
      'balcony', 'elevator', 'backup_generator', 'water_tank',
      'cctv', 'playground', 'laundry', 'shopping_center'
    ]
  }],

  // Media
  images: [{
    url: { type: String, required: true },
    caption: String,
    isPrimary: { type: Boolean, default: false }
  }],
  videoTour: String,
  documents: [{
    type: String,
    url: String,
    uploadedAt: { type: Date, default: Date.now }
  }],

  // Legal Compliance
  compliance: {
    ratesPaid: Boolean,
    nemaApproved: Boolean,
    fireCertificate: Boolean
  },
  contractUrl: { type: String, match: [/^https?:\/\//, 'Please use a valid URL'] },

  // Verification and compliance
  verified: { type: Boolean, default: false },
  verifiedAt: Date,
  verifiedBy: { type: Schema.Types.ObjectId, ref: 'User' },

  // Metadata
  views: { type: Number, default: 0 },
  featured: { type: Boolean, default: false },
  listingDate: { type: Date, default: Date.now },
  metadata: { type: Schema.Types.Mixed, default: {} }
}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Indexes
propertySchema.index({ 'address.coordinates': '2dsphere' });
propertySchema.index({ 'address.area': 1, status: 1 });
propertySchema.index({ 'address.city': 1, status: 1 });
propertySchema.index({ type: 1, status: 1 });
propertySchema.index({ landlord: 1, status: 1 });
propertySchema.index({ 'rent.amount': 1, status: 1 });
propertySchema.index({ featured: 1, listingDate: -1 });
propertySchema.index({ subcounty: 1, rent: 1 });
propertySchema.index({ title: 'text', description: 'text' });

// Virtual properties. These run during toJSON/toObject even when a Property is
// populated with a subset of fields, so each must tolerate missing paths
// (otherwise serializing a partially-populated Property throws).
propertySchema.virtual('fullAddress').get(function() {
  const addr = this.address;
  if (!addr) return null;
  return `${addr.street}, ${addr.area}, ${addr.city}, ${addr.county}${addr.postalCode ? ' ' + addr.postalCode : ''}`;
});

propertySchema.virtual('primaryImage').get(function() {
  const images = this.images || [];
  const primary = images.find(img => img.isPrimary);
  return primary ? primary.url : (images.length > 0 ? images[0].url : null);
});

propertySchema.virtual('rentDisplay').get(function() {
  if (!this.rent?.amount) return null;
  return `${this.rent.currency || 'KES'} ${this.rent.amount?.toLocaleString()}/${this.rent.paymentFrequency || 'monthly'}`;
});

propertySchema.virtual('depositAmount').get(function() {
  return this.deposit || (this.rent ? this.rent.amount * 2 : 0);
});

propertySchema.virtual('formattedRent').get(function() {
  if (!this.rent || this.rent.amount == null) return null;
  return `KES ${this.rent.amount.toLocaleString('en-KE')}`;
});

propertySchema.virtual('totalMonthlyCost').get(function() {
  const rent = this.rent?.amount || 0;
  const utilitiesTotal = (this.utilities || []).reduce((sum, u) => sum + (u.amount || 0), 0);
  return rent + utilitiesTotal;
});

propertySchema.virtual('coordinates').get(function() {
  return this.address?.coordinates?.coordinates?.join(', ') || '';
});

// Instance methods
propertySchema.methods.getWaterStatus = function() {
  return this.waterSchedule && this.waterSchedule.size > 0 ? 'Rationed' : 'Available';
};

propertySchema.methods.linkContact = function(contactId, relationship, notes = '') {
  const existing = this.relatedContacts.find(
    rc => rc.contact.toString() === contactId.toString()
  );
  
  if (existing) {
    existing.relationship = relationship;
    existing.date = new Date();
    existing.notes = notes;
  } else {
    this.relatedContacts.push({
      contact: contactId,
      relationship,
      notes,
      date: new Date()
    });
  }
  
  return this.save();
};

propertySchema.methods.addToHistory = function(event, description, amount = null, performedBy = null) {
  this.history.push({
    event,
    description,
    amount,
    performedBy,
    date: new Date()
  });
  return this.save();
};

propertySchema.methods.calculateInvestmentMetrics = function() {
  if (!this.investment.purchasePrice) return this;
  
  const totalInvestment = this.investment.purchasePrice + (this.investment.renovationCosts || 0);
  const annualIncome = (this.investment.actualRentalIncome || this.investment.projectedRentalIncome || 0) * 12;
  const spent = this.investment.expenses || {};
  const totalExpenses = ['propertyTax', 'insurance', 'maintenance', 'utilities', 'management', 'other'].reduce((sum, key) => sum + (Number(spent[key]) || 0), 0);
  const noi = annualIncome - totalExpenses;
  
  this.investment.capRate = totalInvestment > 0 ? (noi / totalInvestment) * 100 : 0;
  this.investment.cashFlow = noi / 12;
  this.investment.roi = totalInvestment > 0 ? ((noi / totalInvestment) * 100) : 0;
  
  return this.save();
};

propertySchema.methods.updateListingPrice = function(newPrice, reason = '') {
  if (!this.listing.priceHistory) {
    this.listing.priceHistory = [];
  }
  
  this.listing.priceHistory.push({
    price: this.listing.listPrice,
    date: new Date(),
    reason
  });
  
  this.listing.listPrice = newPrice;
  
  this.addToHistory('price_change', `Price changed to ${newPrice}. Reason: ${reason}`, newPrice);
  
  return this.save();
};

propertySchema.methods.markAsOccupied = function(tenantId, leaseStart, leaseEnd, rentDueDate = 1) {
  this.status = 'occupied';
  this.isAvailable = false;
  this.currentTenant = { tenantId, leaseStart, leaseEnd, rentDueDate };
  return this.save();
};

propertySchema.methods.markAsAvailable = function() {
  this.status = 'available';
  this.isAvailable = true;
  this.currentTenant = {};
  return this.save();
};

propertySchema.methods.updateRent = function(newAmount) {
  this.rent.amount = newAmount;
  return this.save();
};

propertySchema.methods.addImage = function(imageUrl, caption = '', isPrimary = false) {
  if (isPrimary) {
    this.images.forEach(img => img.isPrimary = false);
  }
  this.images.push({ url: imageUrl, caption, isPrimary: isPrimary || this.images.length === 0 });
  return this.save();
};

propertySchema.methods.incrementViews = function() {
  this.views += 1;
  return this.save();
};

// Middleware
propertySchema.pre('validate', function(next) {
  // Only persist the GeoJSON subdocument when a [lng, lat] pair is provided.
  // A partial value ({ type: 'Point' } alone, or an empty coordinates array)
  // passes validation but is rejected by the 2dsphere index at insert time.
  const geo = this.address && this.address.coordinates;
  if (geo && Array.isArray(geo.coordinates) && geo.coordinates.length === 2) {
    geo.type = 'Point';
  } else if (this.address) {
    this.address.coordinates = undefined;
  }
  next();
});

propertySchema.pre('save', function(next) {
  if (this.images && this.images.length > 0) {
    let primaryCount = 0;
    this.images.forEach((img, index) => {
      if (img.isPrimary) {
        primaryCount++;
        if (primaryCount > 1) {
          img.isPrimary = false;
        }
      }
    });
    if (primaryCount === 0) {
      this.images[0].isPrimary = true;
    }
  }
  if (this.isModified('status')) {
    this.isAvailable = this.status === 'available';
  } else if (this.isModified('isAvailable')) {
    this.status = this.isAvailable ? 'available' : 'occupied';
  }
  next();
});

propertySchema.post('save', function(doc, next) {
  if (this.isNew) {
    mongoose.model('User').updateOne(
      { _id: doc.landlord },
      { $inc: { propertyCount: 1 } }
    ).exec();
  }
  next();
});

// Static methods
propertySchema.statics.findAvailable = function(filters = {}) {
  const query = { status: 'available', isAvailable: true };
  if (filters.city) query['address.city'] = new RegExp(filters.city, 'i');
  if (filters.area) query['address.area'] = new RegExp(filters.area, 'i');
  if (filters.type) query.type = filters.type;
  if (filters.minRent || filters.maxRent) {
    query['rent.amount'] = {};
    if (filters.minRent) query['rent.amount'].$gte = filters.minRent;
    if (filters.maxRent) query['rent.amount'].$lte = filters.maxRent;
  }
  if (filters.bedrooms) query.bedrooms = filters.bedrooms;
  if (filters.amenities && filters.amenities.length > 0) query.amenities = { $in: filters.amenities };
  return this.find(query).populate('landlord', 'firstName lastName email phone').sort({ featured: -1, listingDate: -1 });
};

propertySchema.statics.findByLandlord = function(landlordId) {
  return this.find({ landlord: landlordId }).populate('currentTenant.tenantId', 'name email phone').sort({ createdAt: -1 });
};

propertySchema.statics.getAreaStats = async function() {
  const pipeline = [
    { $group: { _id: '$address.area', count: { $sum: 1 }, averageRent: { $avg: '$rent.amount' }, availableCount: { $sum: { $cond: [{ $eq: ['$status', 'available'] }, 1, 0] } } } },
    { $sort: { count: -1 } }
  ];
  return this.aggregate(pipeline);
};

propertySchema.statics.getRentStats = async function(by = '$subcounty') {
  return this.aggregate([
    { $group: { _id: by, averageRent: { $avg: '$rent.amount' }, minRent: { $min: '$rent.amount' }, maxRent: { $max: '$rent.amount' }, count: { $sum: 1 } } },
    { $sort: { averageRent: 1 } }
  ]);
};

module.exports = mongoose.model('Property', propertySchema);