# Connect Gemini

Use:

```text
https://<your-hostname>/mcp
```

## Gemini Web Developer Mode (`/devmode`)

Open **`https://gemini.google.com/devmode`** (no trailing slash; multi-account URLs like `/u/1/devmode` also work). If a cold load redirects to `/app`, enter Developer Mode from the Gemini sidebar under **Settings -> Developer Mode**.

1. In the top bar, open **Choose an app** and select **Create new**.
2. Paste `https://<your-hostname>/mcp` as the MCP Server URL and select **Next**.
3. Acknowledge the custom-app prompt and select **Connect**, then **Agree and continue** on the Google Account Linking screen.
4. Approve the pairing request locally in Aevra (keep **Keep signed in** enabled for automatic refresh across sessions).
5. Enter a **Display name** (for example `Aevra`) and save.

If you revoke or rotate credentials in Aevra, open the **Authentication** tab inside Gemini Developer Mode and select **Reconnect** (or **Disconnect account** / **Use a different account**).

## Fixed Bearer Fallback

If a Gemini client environment only supports static Bearer credentials, create a connector in Aevra and configure its token in the `Authorization: Bearer <token>` header.

## Workspace & Capability Approvals

When approving **workspace access** for Gemini, select **Allow this connection**. Clients that open a new MCP session per call across distributed workers can only resume a workspace-access approval that covers the whole connection. Capability approvals, such as deleting a file, need no wider scope: **Allow** (one time) already works from any session on the same connection.
