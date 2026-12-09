process.env.NODE_ENV ??= "production";
import path from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import { createRequestHandler } from "@remix-run/express";
import { installGlobals } from "@remix-run/node";
import http from "node:http";
import https from "node:https";

// Stop Node reusing sockets that the server is about to close
http.globalAgent = new http.Agent({ keepAlive: false });
https.globalAgent = new https.Agent({ keepAlive: false });

installGlobals();

const root = import.meta.dirname;
const build = await import(
  pathToFileURL(path.join(root, "build/server/index.js")).href
);

const app = express();
app.disable("x-powered-by");
// only trust X-Forwarded-* from cloudflared connecting over loopback
app.set("trust proxy", "loopback");
// --- /cgi guard: stop the image/asset routes from fetching arbitrary URLs ---
// Decode the path repeatedly so double-encoded tricks (%253A) can't slip through.
const fullyDecode = (value) => {
  let current = value;
  for (let i = 0; i < 5; i++) {
    const next = decodeURIComponent(current);
    if (next === current) return current;
    current = next;
  }
  throw new Error("too many encoding layers");
};

app.use((req, res, next) => {
  const rawPath = req.originalUrl.split("?")[0];
  let decoded;
  try {
    decoded = fullyDecode(rawPath);
  } catch {
    return res.status(400).type("text/plain").send("Bad Request");
  }
  if (!/\/cgi\//i.test(decoded)) return next();

  // The /cgi routes only ever need to read plain filenames with GET/HEAD.
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).type("text/plain").send("Method Not Allowed");
  }
  // ":" blocks absolute URLs (http:, file:, data:), ".." and "\" block traversal.
  if (/[:\\\0]|\.\./.test(decoded.replace(/^.*?\/cgi\//i, ""))) {
    console.warn(
      "[cgi-guard] blocked",
      req.get("cf-connecting-ip") ?? req.ip,
      JSON.stringify(rawPath).slice(0, 200)
    );
    return res.status(400).type("text/plain").send("Bad Request");
  }
  next();
});
app.use(
  "/assets",
  express.static(path.join(root, "build/client/assets"), {
    immutable: true,
    maxAge: "1y",
  })
);
app.use(express.static(path.join(root, "build/client"), { maxAge: "1h" }));
app.all("*", createRequestHandler({ build, mode: process.env.NODE_ENV }));

const port = Number(process.env.PORT) || 3000;
app.listen(port, "127.0.0.1", () => console.log(`builder on 127.0.0.1:${port}`));