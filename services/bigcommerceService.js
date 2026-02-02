const axios = require("axios");

class BigCommerceService {
  /**
   * Get BigCommerce API base URL for a store
   */
  getApiUrl(storeHash) {
    return `https://api.bigcommerce.com/stores/${storeHash}/v3`;
  }

  /**
   * Get BigCommerce API headers with authentication
   */
  getHeaders(accessToken) {
    return {
      "X-Auth-Token": accessToken,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  /**
   * Exchange authorization code for access token
   */
  async exchangeCodeForToken(code, storeHash, clientId, clientSecret) {
    try {
      const response = await axios.post(
        `https://login.bigcommerce.com/oauth2/token`,
        {
          client_id: clientId,
          client_secret: clientSecret,
          code: code,
          grant_type: "authorization_code",
          redirect_uri: process.env.BIGCOMMERCE_OAUTH_REDIRECT_URI,
          context: `stores/${storeHash}`,
        },
        {
          headers: {
            "Content-Type": "application/json",
          },
        }
      );

      return {
        success: true,
        accessToken: response.data.access_token,
        user: response.data.user,
        scope: response.data.scope,
      };
    } catch (error) {
      const errorData = error.response?.data || error.message;
      console.error("Error exchanging code for token:", {
        status: error.response?.status,
        statusText: error.response?.statusText,
        data: errorData,
        message: error.message,
      });
      return {
        success: false,
        error: errorData,
        status: error.response?.status,
      };
    }
  }

  /**
   * Get store information
   * Note: Store info endpoint is in v2 API, not v3
   */
  async getStoreInfo(storeHash, accessToken) {
    try {
      // Use v2 API for store information (v3 doesn't have this endpoint)
      const response = await axios.get(
        `https://api.bigcommerce.com/stores/${storeHash}/v2/store`,
        {
          headers: this.getHeaders(accessToken),
        }
      );

      return {
        success: true,
        data: response.data,
      };
    } catch (error) {
      console.error("Error fetching store info:", error.response?.data || error.message);
      return {
        success: false,
        error: error.response?.data || error.message,
      };
    }
  }

  /**
   * Install widget script on BigCommerce storefront
   */
  async installWidgetScript(storeHash, accessToken, widgetId, widgetToken) {
    try {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.CLIENT_URL || "";
      const scriptContent = `<script src="${appUrl}openai/widget/${widgetId}/${widgetToken}"></script>`;

      const scriptData = {
        name: "Chataffy Chat Widget",
        description: "AI-powered customer support chat widget",
        html: scriptContent,
        src: `${appUrl}openai/widget/${widgetId}/${widgetToken}`,
        auto_uninstall: true,
        load_method: "default",
        location: "footer",
        visibility: "storefront",
        kind: "script_tag",
      };

      const response = await axios.post(
        `${this.getApiUrl(storeHash)}/content/scripts`,
        scriptData,
        {
          headers: this.getHeaders(accessToken),
        }
      );

      return {
        success: true,
        scriptId: response.data.data.id,
        data: response.data.data,
      };
    } catch (error) {
      console.error("Error installing widget script:", error.response?.data || error.message);
      return {
        success: false,
        error: error.response?.data || error.message,
      };
    }
  }

  /**
   * Update widget script on BigCommerce storefront
   */
  async updateWidgetScript(storeHash, accessToken, scriptId, widgetId, widgetToken) {
    try {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.CLIENT_URL || "";
      const scriptContent = `<script src="${appUrl}openai/widget/${widgetId}/${widgetToken}"></script>`;

      const scriptData = {
        html: scriptContent,
        src: `${appUrl}openai/widget/${widgetId}/${widgetToken}`,
      };

      const response = await axios.put(
        `${this.getApiUrl(storeHash)}/content/scripts/${scriptId}`,
        scriptData,
        {
          headers: this.getHeaders(accessToken),
        }
      );

      return {
        success: true,
        data: response.data.data,
      };
    } catch (error) {
      console.error("Error updating widget script:", error.response?.data || error.message);
      return {
        success: false,
        error: error.response?.data || error.message,
      };
    }
  }

  /**
   * Uninstall widget script from BigCommerce storefront
   */
  async uninstallWidgetScript(storeHash, accessToken, scriptId) {
    try {
      await axios.delete(
        `${this.getApiUrl(storeHash)}/content/scripts/${scriptId}`,
        {
          headers: this.getHeaders(accessToken),
        }
      );

      return {
        success: true,
      };
    } catch (error) {
      console.error("Error uninstalling widget script:", error.response?.data || error.message);
      // Don't fail if script already doesn't exist
      if (error.response?.status === 404) {
        return {
          success: true,
          message: "Script already removed",
        };
      }
      return {
        success: false,
        error: error.response?.data || error.message,
      };
    }
  }

  /**
   * Verify OAuth signature (for webhook security)
   */
  verifySignature(payload, signature, clientSecret) {
    const crypto = require("crypto");
    const hash = crypto
      .createHmac("sha256", clientSecret)
      .update(payload)
      .digest("base64");
    return hash === signature;
  }
}

module.exports = new BigCommerceService();
