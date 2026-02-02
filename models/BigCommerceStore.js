const mongoose = require("mongoose");
const { Schema } = mongoose;
const crypto = require("crypto");

const bigCommerceStoreSchema = new Schema(
  {
    storeHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    accessToken: {
      type: String,
      required: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      required: false, // Allow null initially, will be set when user loads app
      ref: "User",
      index: true,
    },
    bigcommerceUserId: {
      type: Number,
      required: false, // BigCommerce's user ID (numeric, not MongoDB ObjectId)
      index: true,
    },
    scriptId: {
      type: String,
      default: null,
    },
    widgetId: {
      type: String,
      default: null,
    },
    widgetToken: {
      type: String,
      default: null,
    },
    installedAt: {
      type: Date,
      default: Date.now,
    },
    status: {
      type: String,
      enum: ["active", "inactive", "uninstalled"],
      default: "active",
    },
    storeName: {
      type: String,
      default: "",
    },
    storeUrl: {
      type: String,
      default: "",
    },
  },
  { timestamps: true }
);

// Encrypt access token before saving
bigCommerceStoreSchema.pre("save", async function (next) {
  if (!this.isModified("accessToken")) {
    return next();
  }
  
  // Skip encryption if already encrypted (contains colon separator)
  if (this.accessToken && this.accessToken.includes(":")) {
    return next();
  }
  
  try {
    const algorithm = "aes-256-cbc";
    const secretKey = process.env.ENCRYPTION_KEY;
    
    if (!secretKey) {
      console.warn("ENCRYPTION_KEY not set. Storing token unencrypted (not recommended for production).");
      return next();
    }
    
    const iv = crypto.randomBytes(16);
    const key = Buffer.from(secretKey, "hex");
    
    if (key.length !== 32) {
      console.error("ENCRYPTION_KEY must be 32 bytes (64 hex characters)");
      return next(new Error("Invalid encryption key length"));
    }
    
    const cipher = crypto.createCipheriv(algorithm, key, iv);
    let encrypted = cipher.update(this.accessToken, "utf8", "hex");
    encrypted += cipher.final("hex");
    
    this.accessToken = iv.toString("hex") + ":" + encrypted;
    return next();
  } catch (error) {
    console.error("Error encrypting access token:", error);
    return next(error);
  }
});

// Method to decrypt access token
bigCommerceStoreSchema.methods.decryptAccessToken = function () {
  try {
    // If token doesn't contain colon, it's not encrypted
    if (!this.accessToken || !this.accessToken.includes(":")) {
      return this.accessToken;
    }
    
    const algorithm = "aes-256-cbc";
    const secretKey = process.env.ENCRYPTION_KEY;
    
    if (!secretKey) {
      console.error("ENCRYPTION_KEY not set. Cannot decrypt token.");
      return null;
    }
    
    const parts = this.accessToken.split(":");
    if (parts.length !== 2) {
      console.error("Invalid encrypted token format");
      return null;
    }
    
    const iv = Buffer.from(parts[0], "hex");
    const encrypted = parts[1];
    const key = Buffer.from(secretKey, "hex");
    
    if (key.length !== 32) {
      console.error("ENCRYPTION_KEY must be 32 bytes (64 hex characters)");
      return null;
    }
    
    const decipher = crypto.createDecipheriv(algorithm, key, iv);
    let decrypted = decipher.update(encrypted, "hex", "utf8");
    decrypted += decipher.final("utf8");
    
    return decrypted;
  } catch (error) {
    console.error("Error decrypting access token:", error);
    return null;
  }
};

// Static method to find active stores for a user
bigCommerceStoreSchema.statics.findActiveStoresByUser = function (userId) {
  return this.find({ userId, status: "active" });
};

const BigCommerceStore = mongoose.model("BigCommerceStore", bigCommerceStoreSchema);
module.exports = BigCommerceStore;
