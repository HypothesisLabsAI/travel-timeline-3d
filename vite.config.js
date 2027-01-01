import { defineConfig } from 'vite';
import geocodeHandler from './api/geocode.js';
import routeHandler from './api/route.js';

function adaptVercelHandler(handler) {
  return async (req, res, next) => {
    try {
      const urlObj = new URL(req.url, 'http://localhost');
      req.query = Object.fromEntries(urlObj.searchParams.entries());
      const wrappedRes = {
        statusCode: 200,
        setHeader(k, v) {
          res.setHeader(k, v);
        },
        status(code) {
          res.statusCode = code;
          return this;
        },
        json(payload) {
          if (!res.getHeader('Content-Type')) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
          }
          res.end(JSON.stringify(payload));
        },
      };
      await handler(req, wrappedRes);
    } catch (err) {
      next(err);
    }
  };
}

export default defineConfig({
  server: {
    port: 5173,
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  },
  preview: {
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  },
  plugins: [
    {
      name: 'local-api-proxies',
      configureServer(server) {
        server.middlewares.use('/api/geocode', adaptVercelHandler(geocodeHandler));
        server.middlewares.use('/api/route', adaptVercelHandler(routeHandler));
      },
      configurePreviewServer(server) {
        server.middlewares.use('/api/geocode', adaptVercelHandler(geocodeHandler));
        server.middlewares.use('/api/route', adaptVercelHandler(routeHandler));
      },
    },
  ],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});
