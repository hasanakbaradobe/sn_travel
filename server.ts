import 'dotenv/config';
import express from 'express';
import compression from 'compression';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { apiRouter } from './server/routes/api.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.disable('x-powered-by');
app.set('trust proxy', 1);

// HTTP Response Compression (Gzip / Deflate — skip Server-Sent Events stream)
app.use(compression({
  threshold: 1024,
  filter: (req, res) => {
    if (req.path === '/api/events' || req.headers.accept?.includes('text/event-stream')) {
      return false;
    }
    return compression.filter(req, res);
  },
}));

// Security Headers & Request Hygiene
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Fast Render Cold-Start Wake-Up & Keep-Alive Endpoint (GET & HEAD)
app.all(['/ping', '/api/ping', '/healthz'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Content-Type', 'application/json');
  res.status(200).send('{"ok":true,"status":"awake"}');
});

app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Mount API router
app.use('/api', apiRouter);

// Error handler for API routes
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[API Error]:', err);
  if (!res.headersSent) {
    const status = Number(err?.status) || 500;
    const safeMessage =
      err?.expose || (status >= 400 && status < 500)
        ? err?.message || 'Request could not be processed'
        : 'An internal server error occurred. Please try again.';
    res.status(status).json({
      error: safeMessage,
    });
  }
});

// Locate static dist folder (checks process.cwd()/dist and __dirname/dist dynamically)
const getDistPath = (): string | null => {
  const candidateDistPaths = [
    path.resolve(process.cwd(), 'dist'),
    path.resolve(__dirname, 'dist'),
    path.resolve(process.cwd(), 'public'),
  ];
  return candidateDistPaths.find((p) => fs.existsSync(path.join(p, 'index.html'))) || null;
};

// Middleware to serve static files dynamically
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    return next();
  }

  const currentDistPath = getDistPath();
  if (currentDistPath) {
    express.static(currentDistPath, {
      maxAge: req.path.startsWith('/assets/') ? '1y' : '0',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    })(req, res, next);
  } else {
    next();
  }
});

// SPA wildcard fallback
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return next();
  }
  const currentDistPath = getDistPath();
  if (currentDistPath) {
    const indexPath = path.join(currentDistPath, 'index.html');
    if (fs.existsSync(indexPath)) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      return res.sendFile(indexPath);
    }
  }
  return res
    .status(404)
    .send('Frontend build (dist/index.html) is missing. Please ensure your Render build command is set to "npm run build" and start command is "npm start".');
});

/**
 * Built-in Render Free Tier Keep-Alive Engine:
 * Render automatically injects `RENDER_EXTERNAL_URL` (e.g. https://your-app.onrender.com).
 * By pinging the public HTTPS URL every 4 minutes with a standard browser User-Agent,
 * Render's ingress router registers active external traffic and prevents the container from spinning down.
 */
function startRenderSelfKeepAlive() {
  const externalUrl = (
    process.env.RENDER_EXTERNAL_URL ||
    process.env.PUBLIC_APP_URL ||
    process.env.APP_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');

  if (!externalUrl) {
    return;
  }

  // Strictly active only during daytime business hours (6:00 AM to 6:00 PM Malaysia time / Asia/Kuala_Lumpur by default)
  // After 6:00 PM (18:00), self-ping stops automatically so Render puts the container to sleep overnight.
  const tz = process.env.KEEP_ALIVE_TIMEZONE || 'Asia/Kuala_Lumpur';
  const startHour = Number(process.env.KEEP_ALIVE_START_HOUR ?? 6); // 6:00 AM
  const endHour = Number(process.env.KEEP_ALIVE_END_HOUR ?? 18);    // 6:00 PM
  const pingTarget = `${externalUrl}/ping`;

  console.log(
    `[Keep-Alive] Daytime schedule configured for ${pingTarget} (${startHour}:00 to ${endHour}:00 ${tz}, every 4 minutes)`
  );

  const executeSelfPing = async () => {
    try {
      const hourStr = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour: 'numeric',
        hour12: false,
      }).format(new Date());
      const currentHour = Number(hourStr);
      // Outside 6:00 AM – 6:00 PM, do not ping so Render sleeps all night
      if (!Number.isNaN(currentHour) && (currentHour < startHour || currentHour >= endHour)) {
        return;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      await fetch(`${pingTarget}?t=${Date.now()}`, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'application/json',
          'Cache-Control': 'no-cache',
        },
        signal: controller.signal,
      }).catch(() => {});
      clearTimeout(timer);
    } catch {
      // ignore transient errors
    }
  };

  // Run every 4 minutes (240,000 ms) during active daytime window only
  setInterval(executeSelfPing, 4 * 60 * 1000);
}

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  startRenderSelfKeepAlive();
});
