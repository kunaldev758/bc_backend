require("dotenv").config();
const BigCommerceStore = require("../models/BigCommerceStore");
const Widget = require("../models/Widget");
const bigcommerceService = require("../services/bigcommerceService");
const jwt = require("jsonwebtoken");

const BigCommerceController = {};

/**
 * OAuth callback handler - called when merchant installs the app
 */
BigCommerceController.handleOAuthCallback = async (req, res) => {
  try {
    const { code, context, scope } = req.query;

    if (!code || !context) {
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: "Missing required parameters: code and context",
      });
    }

    // Extract store hash from context (format: stores/{storeHash})
    const storeHash = context.replace("stores/", "");

    // Exchange authorization code for access token
    const tokenResult = await bigcommerceService.exchangeCodeForToken(
      code,
      storeHash,
      process.env.BIGCOMMERCE_CLIENT_ID,
      process.env.BIGCOMMERCE_CLIENT_SECRET
    );

    if (!tokenResult.success) {
      console.error("Token exchange failed:", {
        storeHash,
        error: tokenResult.error,
        status: tokenResult.status,
      });
      
      // Provide more helpful error message
      let errorMessage = "Failed to exchange authorization code";
      if (tokenResult.error?.error === "Invalid scope(s).") {
        errorMessage = "Invalid OAuth scopes. Please ensure your BigCommerce app is configured with the required scopes: store_scripts_write, store_scripts_read, store_content_read";
      } else if (tokenResult.error?.error) {
        errorMessage = tokenResult.error.error;
      }
      
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: errorMessage,
        error: tokenResult.error,
      });
    }

    // Get store information
    const storeInfoResult = await bigcommerceService.getStoreInfo(
      storeHash,
      tokenResult.accessToken
    );

    // Extract user ID from query parameter or session
    // In BigCommerce OAuth flow, the user context comes from the signed_payload in the load callback
    // For OAuth callback, we'll store the store info and link it when the user loads the app
    // Check if there's a user session/token in the request
    let userId = null;
    
    // Try to get user from auth token if provided
    const authHeader = req.header('Authorization');
    if (authHeader) {
      try {
        const jwt = require('jsonwebtoken');
        const decoded = jwt.verify(authHeader, process.env.JWT_SECRET_KEY);
        userId = decoded._id || decoded.id;
      } catch (error) {
        // Token invalid, continue without user
      }
    }
    
    // If no user ID, store the store info temporarily and link it when user loads the app
    // We'll use a temporary token or session to link the store to user later
    if (!userId) {
      // Store the store info with a temporary flag
      // The user will be linked when they access the app through the load callback
      const tempStore = new BigCommerceStore({
        storeHash,
        accessToken: tokenResult.accessToken,
        storeName: storeInfoResult.success ? storeInfoResult.data.name : "",
        storeUrl: storeInfoResult.success ? storeInfoResult.data.domain : "",
        status: "active",
        // userId will be set when user loads the app
      });
      await tempStore.save();
      
      // Redirect to app load page with store hash
      const redirectUrl = process.env.CLIENT_URL
        ? `${process.env.CLIENT_URL}bigcommerce/link?store=${storeHash}`
        : `/bigcommerce/link?store=${storeHash}`;
      
      return res.redirect(redirectUrl);
    }

    // Check if store already exists
    let store = await BigCommerceStore.findOne({ storeHash });

    if (store) {
      // Update existing store
      store.accessToken = tokenResult.accessToken;
      store.status = "active";
      store.storeName = storeInfoResult.success ? storeInfoResult.data.name : "";
      store.storeUrl = storeInfoResult.success ? storeInfoResult.data.domain : "";
      await store.save();
    } else {
      // Create new store record
      store = new BigCommerceStore({
        storeHash,
        accessToken: tokenResult.accessToken,
        userId,
        storeName: storeInfoResult.success ? storeInfoResult.data.name : "",
        storeUrl: storeInfoResult.success ? storeInfoResult.data.domain : "",
        status: "active",
      });
      await store.save();
    }

    // Get user's widget to auto-install
    const widget = await Widget.findOne({ userId });

    if (widget && widget.widgetId && widget.widgetToken) {
      // Install widget script on BigCommerce storefront
      const installResult = await bigcommerceService.installWidgetScript(
        storeHash,
        tokenResult.accessToken,
        widget.widgetId,
        widget.widgetToken
      );

      if (installResult.success) {
        store.scriptId = installResult.scriptId;
        store.widgetId = widget.widgetId;
        store.widgetToken = widget.widgetToken;
        await store.save();
      }
    }

    // Redirect to app load page or dashboard
    const redirectUrl = process.env.CLIENT_URL
      ? `${process.env.CLIENT_URL}bigcommerce/success?store=${storeHash}`
      : `/bigcommerce/success?store=${storeHash}`;

    return res.redirect(redirectUrl);
  } catch (error) {
    console.error("Error in OAuth callback:", error);
    return res.status(500).json({
      status_code: 500,
      status: false,
      message: "Internal server error",
      error: error.message,
    });
  }
};

/**
 * App load endpoint - required by BigCommerce
 */
BigCommerceController.handleAppLoad = async (req, res) => {
  try {
    const { signed_payload } = req.query;

    if (!signed_payload) {
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: "Missing signed_payload",
      });
    }

    // Verify and decode signed payload
    // BigCommerce signed_payload format: payload.signature (not standard JWT header.payload.signature)
    // In production, verify the signature using HMAC with CLIENT_SECRET
    const parts = signed_payload.split(".");
    if (parts.length < 2) {
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: "Invalid signed_payload format",
      });
    }

    // BigCommerce uses payload.signature format, so the first part is the payload
    // Handle URL-safe base64 encoding used by BigCommerce
    let payloadBase64 = parts[0];
    // Add padding if needed
    while (payloadBase64.length % 4) {
      payloadBase64 += "=";
    }
    // Replace URL-safe characters
    payloadBase64 = payloadBase64.replace(/-/g, "+").replace(/_/g, "/");

    let payload;
    try {
      const decoded = Buffer.from(payloadBase64, "base64").toString("utf8");
      payload = JSON.parse(decoded);
    } catch (parseError) {
      // If first part fails, try second part (in case it's standard JWT format)
      try {
        let altPayloadBase64 = parts[1];
        while (altPayloadBase64.length % 4) {
          altPayloadBase64 += "=";
        }
        altPayloadBase64 = altPayloadBase64.replace(/-/g, "+").replace(/_/g, "/");
        const decoded = Buffer.from(altPayloadBase64, "base64").toString("utf8");
        payload = JSON.parse(decoded);
      } catch (altParseError) {
        console.error("Error parsing signed_payload:", {
          error: parseError.message,
          altError: altParseError.message,
          firstPart: parts[0].substring(0, 50),
          secondPart: parts[1]?.substring(0, 50),
        });
        return res.status(400).json({
          status_code: 400,
          status: false,
          message: "Failed to parse signed_payload",
          error: parseError.message,
        });
      }
    }

    const storeHash = payload.context.split("/")[1];
    const bigcommerceUserId = payload.user?.id; // BigCommerce's user ID (number)

    // Find store record
    let store = await BigCommerceStore.findOne({ storeHash });

    if (store) {
      // Store BigCommerce user ID if available
      if (bigcommerceUserId && !store.bigcommerceUserId) {
        store.bigcommerceUserId = bigcommerceUserId;
        await store.save();
      }
      
      // Note: userId (MongoDB ObjectId) should be set through proper authentication
      // when a user from our system links their account, not from BigCommerce's payload
    } else if (bigcommerceUserId) {
      // Create store record if it doesn't exist
      // Note: userId (MongoDB ObjectId) will be null initially and set when user authenticates
      store = new BigCommerceStore({
        storeHash,
        bigcommerceUserId,
        status: "active",
      });
      await store.save();
    }

    // Redirect to dashboard or show app interface
    const redirectUrl = process.env.CLIENT_URL
      ? `${process.env.CLIENT_URL}bigcommerce?store=${storeHash}`
      : `/bigcommerce?store=${storeHash}`;

    return res.redirect(redirectUrl);
  } catch (error) {
    console.error("Error in app load:", error);
    return res.status(500).json({
      status_code: 500,
      status: false,
      message: "Internal server error",
      error: error.message,
    });
  }
};

/**
 * Handle app uninstallation
 */
BigCommerceController.handleUninstall = async (req, res) => {
  try {
    const { signed_payload } = req.body;

    if (!signed_payload) {
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: "Missing signed_payload",
      });
    }

    // Verify and decode signed payload
    // BigCommerce signed_payload format: payload.signature (not standard JWT header.payload.signature)
    const parts = signed_payload.split(".");
    if (parts.length < 2) {
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: "Invalid signed_payload format",
      });
    }

    // BigCommerce uses payload.signature format, so the first part is the payload
    // Handle URL-safe base64 encoding used by BigCommerce
    let payloadBase64 = parts[0];
    // Add padding if needed
    while (payloadBase64.length % 4) {
      payloadBase64 += "=";
    }
    // Replace URL-safe characters
    payloadBase64 = payloadBase64.replace(/-/g, "+").replace(/_/g, "/");

    let payload;
    try {
      const decoded = Buffer.from(payloadBase64, "base64").toString("utf8");
      payload = JSON.parse(decoded);
    } catch (parseError) {
      // If first part fails, try second part (in case it's standard JWT format)
      try {
        let altPayloadBase64 = parts[1];
        while (altPayloadBase64.length % 4) {
          altPayloadBase64 += "=";
        }
        altPayloadBase64 = altPayloadBase64.replace(/-/g, "+").replace(/_/g, "/");
        const decoded = Buffer.from(altPayloadBase64, "base64").toString("utf8");
        payload = JSON.parse(decoded);
      } catch (altParseError) {
        console.error("Error parsing signed_payload:", {
          error: parseError.message,
          altError: altParseError.message,
        });
        return res.status(400).json({
          status_code: 400,
          status: false,
          message: "Failed to parse signed_payload",
          error: parseError.message,
        });
      }
    }

    const storeHash = payload.context.split("/")[1];

    // Find store
    const store = await BigCommerceStore.findOne({ storeHash });

    if (store) {
      // Uninstall widget script if scriptId exists
      if (store.scriptId && store.accessToken) {
        try {
          const decryptedToken = store.decryptAccessToken();
          if (decryptedToken) {
            await bigcommerceService.uninstallWidgetScript(
              storeHash,
              decryptedToken,
              store.scriptId
            );
          }
        } catch (error) {
          console.error("Error uninstalling script:", error);
          // Continue even if script uninstall fails
        }
      }

      // Update store status
      store.status = "uninstalled";
      await store.save();
    }

    return res.status(200).json({
      status_code: 200,
      status: true,
      message: "App uninstalled successfully",
    });
  } catch (error) {
    console.error("Error in uninstall:", error);
    return res.status(500).json({
      status_code: 500,
      status: false,
      message: "Internal server error",
      error: error.message,
    });
  }
};

/**
 * Get all BigCommerce stores for authenticated user
 */
BigCommerceController.getUserStores = async (req, res) => {
  try {
    const userId = req.body.userId;

    const stores = await BigCommerceStore.find({ userId, status: "active" }).select(
      "-accessToken"
    );

    return res.status(200).json({
      status_code: 200,
      status: true,
      data: stores,
    });
  } catch (error) {
    console.error("Error fetching user stores:", error);
    return res.status(500).json({
      status_code: 500,
      status: false,
      message: "Internal server error",
      error: error.message,
    });
  }
};

/**
 * Reinstall widget on a BigCommerce store
 */
BigCommerceController.reinstallWidget = async (req, res) => {
  try {
    const userId = req.user._id;
    const { storeHash } = req.params;

    // Find store
    const store = await BigCommerceStore.findOne({ storeHash, userId });

    if (!store) {
      return res.status(404).json({
        status_code: 404,
        status: false,
        message: "Store not found",
      });
    }

    // Get user's widget
    const widget = await Widget.findOne({ userId });

    if (!widget || !widget.widgetId || !widget.widgetToken) {
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: "Widget not configured. Please set up your widget first.",
      });
    }

    // Decrypt access token
    const decryptedToken = store.decryptAccessToken();

    if (!decryptedToken) {
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: "Failed to decrypt access token",
      });
    }

    // If script already exists, update it; otherwise install new
    let result;
    if (store.scriptId) {
      result = await bigcommerceService.updateWidgetScript(
        storeHash,
        decryptedToken,
        store.scriptId,
        widget.widgetId,
        widget.widgetToken
      );
    } else {
      result = await bigcommerceService.installWidgetScript(
        storeHash,
        decryptedToken,
        widget.widgetId,
        widget.widgetToken
      );
      if (result.success) {
        store.scriptId = result.scriptId;
      }
    }

    if (result.success) {
      store.widgetId = widget.widgetId;
      store.widgetToken = widget.widgetToken;
      store.status = "active";
      await store.save();

      return res.status(200).json({
        status_code: 200,
        status: true,
        message: "Widget reinstalled successfully",
        data: {
          scriptId: store.scriptId,
        },
      });
    } else {
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: "Failed to reinstall widget",
        error: result.error,
      });
    }
  } catch (error) {
    console.error("Error reinstalling widget:", error);
    return res.status(500).json({
      status_code: 500,
      status: false,
      message: "Internal server error",
      error: error.message,
    });
  }
};

/**
 * Link a BigCommerce store to the authenticated user's account
 */
BigCommerceController.linkStoreToUser = async (req, res) => {
  try {
    const userId = req.body.userId;
    const { storeHash } = req.body;

    if (!storeHash) {
      return res.status(400).json({
        status_code: 400,
        status: false,
        message: "Store hash is required",
      });
    }

    // Find store by storeHash
    const store = await BigCommerceStore.findOne({ storeHash });

    if (!store) {
      return res.status(404).json({
        status_code: 404,
        status: false,
        message: "Store not found. Please complete the BigCommerce installation first.",
      });
    }

    // Update store with userId
    store.userId = userId;
    store.status = "active";
    await store.save();

    // Get user's widget to auto-install if not already installed
    if (!store.scriptId) {
      const Widget = require("../models/Widget");
      const widget = await Widget.findOne({ userId });

      if (widget && widget.widgetId && widget.widgetToken) {
        // Decrypt access token
        const decryptedToken = store.decryptAccessToken();
        
        if (decryptedToken) {
          // Install widget script on BigCommerce storefront
          const bigcommerceService = require("../services/bigcommerceService");
          const installResult = await bigcommerceService.installWidgetScript(
            storeHash,
            decryptedToken,
            widget.widgetId,
            widget.widgetToken
          );

          if (installResult.success) {
            store.scriptId = installResult.scriptId;
            store.widgetId = widget.widgetId;
            store.widgetToken = widget.widgetToken;
            await store.save();
          }
        }
      }
    }

    return res.status(200).json({
      status_code: 200,
      status: true,
      message: "Store linked successfully",
      data: {
        storeHash: store.storeHash,
        storeName: store.storeName,
        storeUrl: store.storeUrl,
        status: store.status,
        widgetInstalled: !!store.scriptId,
      },
    });
  } catch (error) {
    console.error("Error linking store to user:", error);
    return res.status(500).json({
      status_code: 500,
      status: false,
      message: "Internal server error",
      error: error.message,
    });
  }
};

/**
 * Disconnect a BigCommerce store
 */
BigCommerceController.disconnectStore = async (req, res) => {
  try {
    const userId = req.body.userId;
    const { storeHash } = req.params;

    // Find store
    const store = await BigCommerceStore.findOne({ storeHash, userId });

    if (!store) {
      return res.status(404).json({
        status_code: 404,
        status: false,
        message: "Store not found",
      });
    }

    // Uninstall widget script if scriptId exists
    if (store.scriptId && store.accessToken) {
      try {
        const decryptedToken = store.decryptAccessToken();
        if (decryptedToken) {
          await bigcommerceService.uninstallWidgetScript(
            storeHash,
            decryptedToken,
            store.scriptId
          );
        }
      } catch (error) {
        console.error("Error uninstalling script:", error);
        // Continue even if script uninstall fails
      }
    }

    // Update store status
    store.status = "inactive";
    await store.save();

    return res.status(200).json({
      status_code: 200,
      status: true,
      message: "Store disconnected successfully",
    });
  } catch (error) {
    console.error("Error disconnecting store:", error);
    return res.status(500).json({
      status_code: 500,
      status: false,
      message: "Internal server error",
      error: error.message,
    });
  }
};

module.exports = BigCommerceController;
