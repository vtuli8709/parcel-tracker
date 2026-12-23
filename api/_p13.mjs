import fs from 'fs';
const p='C:/Users/vtuli/OneDrive/Documents/Default/Project/parcel-tracker/api/src/index.ts';
let s=fs.readFileSync(p,'utf8');

const old = `  // Email connection (start OAuth) - personal MVP stubs
  fastify.get("/v1/email-connections/start", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const provider = String((request.query as any)?.provider || "gmail");
      if (provider === "outlook") {
        return { provider, message: "Outlook connect needs Microsoft OAuth app setup (client id/secret). Not connected yet." };
      }
      return { provider, message: "Gmail connect needs Google OAuth app setup (client id/secret). Not connected yet." };
    },
  });`;

const neu = `  // Email connections (multi-account)
  fastify.get("/v1/email-connections", {
    preHandler: [requireAuth],
    handler: async (request) => {
      const userId = (request as any).jwtPayload.userId;
      const rows = all(db.prepare("SELECT id, provider, emailAddress, status, lastSyncAt, createdAt FROM EmailConnection WHERE userId=? ORDER BY createdAt DESC"), userId);
      return rows;
    },
  });

  fastify.get("/v1/email-connections/start", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const provider = String((request.query as any)?.provider || "gmail");
      const id = uuidv4();
      const base = process.env.PUBLIC_BASE_URL || "http://127.0.0.1:3000";

      if (provider === "gmail") {
        const clientId = process.env.GOOGLE_CLIENT_ID;
        const redirectUri = process.env.GOOGLE_REDIRECT_URI || (base + "/v1/email-connections/callback/google");
        if (!clientId) return reply.code(400).send({ error: "missing_google_client_id", message: "Missing GOOGLE_CLIENT_ID in api/.env" });
        db.prepare("INSERT INTO EmailConnection (id, userId, provider, status) VALUES (?, ?, 'gmail', 'pending')").run(id, userId);
        const params = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          access_type: "offline",
          prompt: "consent",
          scope: "openid email profile https://www.googleapis.com/auth/gmail.readonly",
          state: id,
        });
        return { url: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString(), id };
      }

      if (provider === "outlook") {
        const clientId = process.env.MICROSOFT_CLIENT_ID;
        const redirectUri = process.env.MICROSOFT_REDIRECT_URI || (base + "/v1/email-connections/callback/outlook");
        if (!clientId) return reply.code(400).send({ error: "missing_microsoft_client_id", message: "Missing MICROSOFT_CLIENT_ID in api/.env" });
        db.prepare("INSERT INTO EmailConnection (id, userId, provider, status) VALUES (?, ?, 'outlook', 'pending')").run(id, userId);
        const params = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          response_mode: "query",
          scope: "offline_access openid email profile Mail.Read",
          state: id,
        });
        const tenant = process.env.MICROSOFT_TENANT || "common";
        return { url: "https://login.microsoftonline.com/" + tenant + "/oauth2/v2.0/authorize?" + params.toString(), id };
      }

      return reply.code(400).send({ error: "unsupported_provider" });
    },
  });

  fastify.get("/v1/email-connections/callback/google", {
    handler: async (request, reply) => {
      const { code, state, error } = request.query as any;
      if (error) return reply.type("text/html").send("<h3>Google connect failed</h3><p>"+String(error)+"</p>");
      const conn = get(db.prepare("SELECT * FROM EmailConnection WHERE id=? AND provider='gmail'"), state);
      if (!conn) return reply.code(400).send("Invalid state");
      const clientId = process.env.GOOGLE_CLIENT_ID;
      const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
      const redirectUri = process.env.GOOGLE_REDIRECT_URI || ((process.env.PUBLIC_BASE_URL || "http://127.0.0.1:3000") + "/v1/email-connections/callback/google");
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: clientId || "", client_secret: clientSecret || "", redirect_uri: redirectUri, grant_type: "authorization_code" }),
      });
      const tokenJson: any = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok) {
        db.prepare("UPDATE EmailConnection SET status='error', updatedAt=datetime('now') WHERE id=?").run(state);
        return reply.type("text/html").send("<h3>Google connect failed</h3><pre>"+JSON.stringify(tokenJson).slice(0,500)+"</pre>");
      }
      // get email
      let emailAddress = null;
      try {
        const prof = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: "Bearer " + tokenJson.access_token } });
        const pj: any = await prof.json();
        emailAddress = pj.email || null;
      } catch {}
      const expiresAt = tokenJson.expires_in ? new Date(Date.now() + tokenJson.expires_in*1000).toISOString() : null;
      db.prepare("UPDATE EmailConnection SET status='connected', emailAddress=?, accessToken=?, refreshToken=COALESCE(?, refreshToken), tokenExpiresAt=?, scopes=?, updatedAt=datetime('now') WHERE id=?")
        .run(emailAddress, tokenJson.access_token || null, tokenJson.refresh_token || null, expiresAt, tokenJson.scope || null, state);
      return reply.type("text/html").send("<h3>Gmail connected</h3><p>"+(emailAddress||"Account connected")+". You can close this window and go back to the app.</p>");
    },
  });

  fastify.get("/v1/email-connections/callback/outlook", {
    handler: async (request, reply) => {
      const { code, state, error, error_description } = request.query as any;
      if (error) return reply.type("text/html").send("<h3>Outlook connect failed</h3><p>"+String(error_description||error)+"</p>");
      const conn = get(db.prepare("SELECT * FROM EmailConnection WHERE id=? AND provider='outlook'"), state);
      if (!conn) return reply.code(400).send("Invalid state");
      const clientId = process.env.MICROSOFT_CLIENT_ID;
      const clientSecret = process.env.MICROSOFT_CLIENT_SECRET;
      const redirectUri = process.env.MICROSOFT_REDIRECT_URI || ((process.env.PUBLIC_BASE_URL || "http://127.0.0.1:3000") + "/v1/email-connections/callback/outlook");
      const tenant = process.env.MICROSOFT_TENANT || "common";
      const tokenRes = await fetch("https://login.microsoftonline.com/" + tenant + "/oauth2/v2.0/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: clientId || "", client_secret: clientSecret || "", redirect_uri: redirectUri, grant_type: "authorization_code", scope: "offline_access openid email profile Mail.Read" }),
      });
      const tokenJson: any = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok) {
        db.prepare("UPDATE EmailConnection SET status='error', updatedAt=datetime('now') WHERE id=?").run(state);
        return reply.type("text/html").send("<h3>Outlook connect failed</h3><pre>"+JSON.stringify(tokenJson).slice(0,500)+"</pre>");
      }
      let emailAddress = null;
      try {
        const prof = await fetch("https://graph.microsoft.com/v1.0/me", { headers: { Authorization: "Bearer " + tokenJson.access_token } });
        const pj: any = await prof.json();
        emailAddress = pj.mail || pj.userPrincipalName || null;
      } catch {}
      const expiresAt = tokenJson.expires_in ? new Date(Date.now() + tokenJson.expires_in*1000).toISOString() : null;
      db.prepare("UPDATE EmailConnection SET status='connected', emailAddress=?, accessToken=?, refreshToken=COALESCE(?, refreshToken), tokenExpiresAt=?, scopes=?, updatedAt=datetime('now') WHERE id=?")
        .run(emailAddress, tokenJson.access_token || null, tokenJson.refresh_token || null, expiresAt, tokenJson.scope || null, state);
      return reply.type("text/html").send("<h3>Outlook connected</h3><p>"+(emailAddress||"Account connected")+". You can close this window and go back to the app.</p>");
    },
  });

  fastify.post("/v1/email-connections/:id/disconnect", {
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const userId = (request as any).jwtPayload.userId;
      const id = (request.params as any).id;
      db.prepare("DELETE FROM EmailConnection WHERE id=? AND userId=?").run(id, userId);
      return { success: true };
    },
  });`;
if(!s.includes(old)){ console.log('NOT FOUND'); process.exit(1); }
s=s.replace(old,neu); fs.writeFileSync(p,s); console.log('ok');