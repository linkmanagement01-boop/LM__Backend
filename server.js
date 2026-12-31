require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const db = require('./config/database');
const errorHandler = require('./middleware/errorHandler');
const logger = require('./utils/logger');

// Import routes
const authRoutes = require('./routes/auth');
const adminRoutes = require("./routes/admin");

const teamRoutes = require('./routes/team');
const managerRoutes = require('./routes/manager');
const writerRoutes = require('./routes/writer');
const bloggerRoutes = require('./routes/blogger');
const accountantRoutes = require('./routes/accountant');
const configRoutes = require('./routes/config');
const threadRoutes = require('./routes/threads');
const chatRoutes = require('./routes/chat');
const clientRoutes = require('./routes/client');
const marketplaceRoutes = require('./routes/marketplace');
const supportRoutes = require('./routes/support');

const app = express();
const PORT = process.env.PORT || 5001;

// Create HTTP server and attach Socket.io
const server = http.createServer(app);

// CORS Configuration - allow multiple origins for development and Cloudflare tunnel
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175', // marketplace frontend (local dev)
  'http://localhost:3000',
  'https://linkmanagement.femur.studio',
  'https://api-linkmanagement.femur.studio',
  'https://kuberfashion.femur.studio',
  'https://api-kuberfashion.femur.studio'
];


// Dynamically add origins from environment variables
if (process.env.CORS_ORIGIN) {
  const envOrigins = process.env.CORS_ORIGIN.split(',').map(o => {
    let origin = o.trim();
    if (origin.endsWith('/')) {
      origin = origin.slice(0, -1);
    }
    return origin;
  });
  
  envOrigins.forEach(origin => {
    if (!allowedOrigins.includes(origin)) {
      allowedOrigins.push(origin);
    }
  });
}

// Helper function to check if origin is allowed
const isOriginAllowed = (origin) => {
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  if (origin.endsWith('.trycloudflare.com')) return true;
  if (origin.endsWith('.femur.studio')) return true;
  // LM Traffic Helper (Chrome extension) saves Ahrefs traffic – it still needs a valid login token
  if (origin.startsWith('chrome-extension://')) return true;

  // Allow local network IPs for testing from other PCs
  if (origin.match(/^https?:\/\/(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/)) return true;
  
  return false;
};
console.log(`🔒 CORS configured for origins: ${allowedOrigins.join(', ')}`);

// Initialize Socket.io with CORS
const io = new Server(server, {
  cors: {
    origin: function (origin, callback) {
      if (isOriginAllowed(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'));
    },
    methods: ['GET', 'POST'],
    credentials: true
  }
});

// Make io accessible to routes/controllers
app.set('io', io);

// Marketplace support chat: rooms are joined only with a valid login token ('support:join')
require('./utils/supportChat').attachSockets(io);

// Socket.io connection handling
io.on('connection', (socket) => {
  console.log(`🔌 Client connected: ${socket.id}`);

  // Join room for specific order updates
  socket.on('join-order', (orderId) => {
    socket.join(`order-${orderId}`);
    console.log(`📦 Socket ${socket.id} joined order-${orderId}`);
  });

  // Leave order room
  socket.on('leave-order', (orderId) => {
    socket.leave(`order-${orderId}`);
    console.log(`📦 Socket ${socket.id} left order-${orderId}`);
  });

  // Join room for orders list updates
  socket.on('join-orders-list', () => {
    socket.join('orders-list');
    console.log(`📋 Socket ${socket.id} joined orders-list`);
  });

  // ===== Chat Events =====
  // Join a chat room (conversation)
  socket.on('join_chat', (threadId) => {
    socket.join(`chat_${threadId}`);
    console.log(`💬 Socket ${socket.id} joined chat_${threadId}`);
  });

  // Leave a chat room
  socket.on('leave_chat', (threadId) => {
    socket.leave(`chat_${threadId}`);
    console.log(`💬 Socket ${socket.id} left chat_${threadId}`);
  });

  // Typing indicator
  socket.on('typing', ({ threadId, userName }) => {
    socket.to(`chat_${threadId}`).emit('user_typing', { userName, threadId });
  });

  // Stop typing indicator
  socket.on('stop_typing', ({ threadId }) => {
    socket.to(`chat_${threadId}`).emit('user_stop_typing', { threadId });
  });

  // User online tracking
  socket.on('user_online', (userId) => {
    socket.userId = userId;
    socket.broadcast.emit('user_status', { userId, online: true });
  });

  socket.on('disconnect', () => {
    if (socket.userId) {
      socket.broadcast.emit('user_status', { userId: socket.userId, online: false });
    }
    console.log(`🔌 Client disconnected: ${socket.id}`);
  });
});

// Export io for use in controllers
module.exports.io = io;

const corsMiddleware = cors({
  origin: function (origin, callback) {
    if (isOriginAllowed(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
});
// The press release partner's "Done" page is an HTML form served by this API itself: its button posts back
// to the API's own address (Origin = the API domain), which is not a website origin – no CORS check there.
app.use((req, res, next) => (req.path.startsWith('/api/public/pr-partner/') ? next() : corsMiddleware(req, res, next)));

// Security Headers
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" } // Allow accessing /uploads from different origins
}));

// GZIP Compression
app.use(compression());

// API Rate Limiting
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300, // Limit each IP to 300 requests per windowMs
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
  // a developer's own PC (npm run dev, not on Railway) isn't limited – every tab and test shares one IP there
  skip: (req) => (process.env.NODE_ENV === 'development' && !(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_PROJECT_ID))
    || req.path.startsWith('/admin/contact-finder/') // has its own limit below – one request per domain would use up 300 in one list
    || (req.path.startsWith('/marketplace/') && require('./utils/partnerMarketplace').anyPartnerKeyOk(req)) // a partner's server (AgencyOS) sends all its clients' requests from one IP
});
app.use('/api/', apiLimiter);
// Contact Finder: one request per domain (lists of up to 200) – its own, higher limit (the controller also caps parallel checks)
app.use('/api/admin/contact-finder/', rateLimit({
  windowMs: 15 * 60 * 1000, max: 1200, standardHeaders: true, legacyHeaders: false,
  message: { message: 'Too many Contact Finder checks – wait a few minutes and click Check the remaining.' }
}));

// Razorpay webhook needs the raw body to check its signature – registered before the JSON parser
if (process.env.MARKETPLACE_ENABLED === 'true') {
  app.post('/api/marketplace/razorpay/webhook', express.raw({ type: 'application/json', limit: '1mb' }), require('./controllers/marketplaceController').razorpayWebhook);
}

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Serve static files from uploads directory
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Request logging middleware - logs ALL incoming requests
app.use((req, res, next) => {
  const startTime = Date.now();

  // Log on request completion
  res.on('finish', () => {
    const duration = Date.now() - startTime;
    const statusColor = res.statusCode >= 400 ? '\x1b[31m' : '\x1b[32m';
    console.log(`${statusColor}[${res.statusCode}]\x1b[0m ${req.method} ${req.originalUrl} - ${duration}ms`);
  });

  next();
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'OK',
    message: 'Workflow Management API is running',
    timestamp: new Date().toISOString(),
    port: PORT,
    corsOrigins: allowedOrigins,
    socketEnabled: true
  });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/public', require('./routes/public')); // public website content (FAQ page)
app.use('/api/admin', adminRoutes);
app.use('/api/team', teamRoutes);
app.use('/api/outreach', require('./routes/outreach')); // Outreach Team panel (marketplace outreach tasks)
app.use('/api/manager', managerRoutes);
app.use('/api/writer', writerRoutes);
app.use('/api/blogger', bloggerRoutes);
app.use('/api/accountant', accountantRoutes);
app.use('/api/config', configRoutes);
app.use('/api/threads', threadRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/support', supportRoutes); // marketplace support chat – staff inbox
app.use('/api/client', clientRoutes);
// Marketplace storefront API (white-label, later India / International) – only when switched on
if (process.env.MARKETPLACE_ENABLED === 'true') {
  app.use('/api/marketplace', marketplaceRoutes);
}

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: 'Not Found',
    message: `Cannot ${req.method} ${req.path}`
  });
});

// Error handling middleware (must be last)
app.use(errorHandler);

// Start server with Socket.io
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Server is running on port ${PORT}`);
  console.log(`🔌 Socket.io enabled for real-time updates`);
  console.log(`📊 Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`🔗 Health check: http://localhost:${PORT}/health`);

  // Marketplace tables/columns are created even while the storefront is off – dashboard pages read some of them
  require('./utils/marketplace').ensureSchema()
    .then(() => require('./utils/marketplacePlan').ensureSchema())
    .then(() => require('./utils/supportChat').ensureSchema())
    .then(() => console.log(`🛒 Marketplace storefront API: ${process.env.MARKETPLACE_ENABLED === 'true' ? 'ON' : 'OFF'}`))
    .catch(err => console.error('Marketplace schema setup failed:', err.message));
  // Pro plan emails (3 days left / ended) – only while the storefront is on
  if (process.env.MARKETPLACE_ENABLED === 'true') require('./utils/marketplacePlanEmails').startPlanReminders();

  // FAQ page content (tabs + order)
  require('./utils/faqs').ensureSchema()
    .then(() => require('./utils/faqs').seedStarterFaqs()) // first questions for the FAQ page – once
    .catch(err => console.error('FAQ setup failed:', err.message));

  // Order lists look up each order's latest process / detail row – without these indexes every lookup scans the table
  const { query } = require('./config/database');
  query(`CREATE INDEX IF NOT EXISTS new_order_processes_order_idx ON new_order_processes (new_order_id, id DESC)`)
    .then(() => query(`CREATE INDEX IF NOT EXISTS new_order_process_details_process_idx ON new_order_process_details (new_order_process_id, id DESC)`))
    .catch(err => console.error('Order index setup failed:', err.message));

  // Ahrefs traffic checks (View All Sites → Check traffic)
  require('./utils/bloggerPrice').ensureSchema().catch(err => console.error('Blogger price lock setup failed:', err.message));
  require('./utils/sitePriceLog').ensureSchema().catch(err => console.error('Site price log setup failed:', err.message));
  require('./utils/siteTraffic').ensureSchema().catch(err => console.error('Site traffic schema setup failed:', err.message));

  // Daily job: save each active site's blog posts (from its sitemap) for the team's keyword search
  require('./jobs/postIndexer').startPostIndexer();
});

module.exports = app;
