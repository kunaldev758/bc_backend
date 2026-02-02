const express = require("express");
const http = require("http");
const dotenv = require("dotenv");
const mongoose = require("mongoose");
const rateLimit = require('express-rate-limit');
const path = require("path");
const fs = require("fs");
const apiRoutes = require("./routes/");
const paymentsRouter = require('./routes/payments');
const cron = require('node-cron');
const { downgradeExpiredPlans } = require('./services/planCronService');

const { initializeSocketController } = require("./socket");

const cors = require("cors");
dotenv.config();
const app = express();
const server = http.createServer(app);

// Trust proxy - required for rate limiting behind reverse proxy/load balancer
// Configure trust proxy securely - only trust first proxy (e.g., load balancer)
// Set to 1 to trust only the first proxy, or use specific IPs in production
app.set('trust proxy', 1);

// Initialize socket controller
initializeSocketController(server);

mongoose.connect(process.env.MONGODB_URI);

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
  console.log("Created uploads directory");
}

app.use(cors());

// Apply rate limit to all requests
// Configure rate limiter to work securely with trust proxy
const limiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 50, // limit each IP to 50 requests per windowMs
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  // Skip the validation since we're handling trust proxy at Express level
  validate: { trustProxy: false, xForwardedForHeader: false },
});

app.use(limiter); // apply to all requests

app.use(express.json());
app.use("/uploads", express.static(uploadsDir));
app.use("/api", apiRoutes);
app.use('/api/paypal', paymentsRouter);
app.use('/api/bigcommerce', require('./routes/bigcommerce'));

// Schedule the plan expiry check to run every day at midnight
cron.schedule('0 0 * * *', () => {
  console.log('Running plan expiry check...');
  downgradeExpiredPlans();
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ message: 'Something went wrong!' });
});

module.exports = { app, server };
