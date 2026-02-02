const express = require("express");
const router = express.Router();
const BigCommerceController = require("../controllers/BigCommerceController");
const middleware = require("../middleware/authMiddleware");

// Public routes (OAuth callbacks - no auth required)
router.get("/auth/callback", BigCommerceController.handleOAuthCallback);
router.get("/auth/load", BigCommerceController.handleAppLoad);
router.post("/uninstall", BigCommerceController.handleUninstall);

// Protected routes (require authentication)
router.get("/stores", middleware, BigCommerceController.getUserStores);
router.post("/stores/:storeHash/reinstall", middleware, BigCommerceController.reinstallWidget);
router.post("/stores/:storeHash/disconnect", middleware, BigCommerceController.disconnectStore);

module.exports = router;
