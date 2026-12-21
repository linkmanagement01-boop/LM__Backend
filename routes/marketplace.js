/**
 * Marketplace storefront API – /api/marketplace/:marketplace/...   (e.g. /api/marketplace/whitelabel/sites)
 * Separate from the internal client area (/api/client). Clients here only see marketplace prices.
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const m = require('../controllers/marketplaceController');

const router = express.Router({ mergeParams: true });

// Guest Post content files from clients (same folder as writer content files)
const contentDir = path.join(__dirname, '../uploads/content-files');
fs.mkdirSync(contentDir, { recursive: true });
const CONTENT_TYPES = ['.pdf', '.doc', '.docx'];
const contentUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, contentDir),
        filename: (req, file, cb) => cb(null, `mp-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(file.originalname).toLowerCase()}`)
    }),
    limits: { fileSize: 25 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        if (CONTENT_TYPES.includes(path.extname(file.originalname).toLowerCase())) return cb(null, true);
        const e = new Error('Only PDF, DOC or DOCX files can be uploaded');
        e.statusCode = 400;
        cb(e);
    }
});
const uploadOne = (req, res, next) => contentUpload.single('file')(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large (max 25 MB)' : err.message;
    res.status(400).json({ error: 'Validation Error', message });
});

// Signup/login are limited per IP to slow down abuse
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too Many Requests', message: 'Too many attempts – please try again in a few minutes' } });

router.use('/:marketplace', m.checkMarketplace);

// Partner marketplaces (AgencyOS): the partner's server opens a session for its client with its secret key
router.post('/:marketplace/partner/session', require('../utils/partnerMarketplace').openSession);

// Public
router.post('/:marketplace/auth/send-code', authLimiter, m.sendSignupCode);
router.post('/:marketplace/auth/verify', authLimiter, m.verifySignupCode);
router.post('/:marketplace/auth/login', authLimiter, m.login);
router.get('/:marketplace/countries', m.getCountries); // signup + profile

// Logged-in marketplace clients
router.get('/:marketplace/me', m.requireClient, m.me);
router.get('/:marketplace/plan', m.requireClient, m.getMyPlan);
router.get('/:marketplace/sites', m.requireClient, m.requireActive, m.getSites);
router.get('/:marketplace/sites/categories', m.requireClient, m.requireActive, m.getCategories);
router.get('/:marketplace/sites/:id/posts', m.requireClient, m.requireActive, m.getSitePosts);
router.post('/:marketplace/uploads/content', m.requireClient, m.requireActive, uploadOne, m.uploadContent);

// Support chat with our team (staff replies show as "Support Team")
const support = require('../controllers/supportController');
const { supportUpload } = require('../utils/supportUpload');
router.get('/:marketplace/support', m.requireClient, support.clientConversation);
router.get('/:marketplace/support/unread', m.requireClient, support.clientUnread);
router.post('/:marketplace/support/messages', m.requireClient, support.clientSend);
router.post('/:marketplace/support/read', m.requireClient, support.clientRead);
router.post('/:marketplace/support/upload', m.requireClient, supportUpload, support.uploadFile);

// Projects (client's own websites + competitors, purchase history per project)
router.get('/:marketplace/projects', m.requireClient, m.requireActive, m.getProjects);
router.post('/:marketplace/projects', m.requireClient, m.requireActive, m.createProject);
router.get('/:marketplace/projects/:id', m.requireClient, m.requireActive, m.getProject);
router.put('/:marketplace/projects/:id/competitors', m.requireClient, m.requireActive, m.updateCompetitors);
router.post('/:marketplace/projects/:id/refresh', m.requireClient, m.requireActive, m.refreshProjectMetrics);
router.delete('/:marketplace/projects/:id', m.requireClient, m.requireActive, m.deleteProject);

router.get('/:marketplace/cart', m.requireClient, m.requireActive, m.getCart);
router.post('/:marketplace/cart', m.requireClient, m.requireActive, m.addToCart);
router.post('/:marketplace/cart/packages', m.requireClient, m.requireActive, m.addPackageToCart);
router.put('/:marketplace/cart/packages/:id', m.requireClient, m.requireActive, m.updateCartPackage);
router.delete('/:marketplace/cart/packages/:id', m.requireClient, m.requireActive, m.removeCartPackage);
router.put('/:marketplace/cart/:id', m.requireClient, m.requireActive, m.updateCartItem);
router.delete('/:marketplace/cart/:id', m.requireClient, m.requireActive, m.removeCartItem);
router.post('/:marketplace/checkout', m.requireClient, m.requireActive, m.checkout);

// Outreach requests: a Pro client asks us to get a site we don't have yet (client sees them read-only)
const outreach = require('../controllers/marketplaceOutreachController');
router.get('/:marketplace/outreach', m.requireClient, m.requireActive, outreach.myRequests);
router.post('/:marketplace/outreach', m.requireClient, m.requireActive, outreach.createRequest);
router.post('/:marketplace/outreach/bulk', m.requireClient, m.requireActive, outreach.createBulk);

// Packages: PBN links + Press Release (delivered by our team with a report)
const packages = require('../controllers/marketplacePackagesController');
router.get('/:marketplace/packages', m.requireClient, m.requireActive, packages.listPackages);
router.post('/:marketplace/packages/order', m.requireClient, m.requireActive, packages.orderPackage);
router.get('/:marketplace/package-orders', m.requireClient, m.requireActive, packages.myOrders);
router.get('/:marketplace/package-orders/:id', m.requireClient, m.requireActive, packages.myOrder);

// SEO Analyzer (Pro only) – the Client Analyzer on the client's own website
const analyzer = require('../controllers/marketplaceAnalyzerController');
const proAnalyzer = [m.requireClient, m.requireActive, analyzer.requirePro];
router.get('/:marketplace/analyzer/config', ...proAnalyzer, analyzer.getConfig);
router.put('/:marketplace/analyzer/keys', authLimiter, ...proAnalyzer, analyzer.saveKeys);
router.delete('/:marketplace/analyzer/keys', ...proAnalyzer, analyzer.deleteKeys);
router.get('/:marketplace/analyzer/charges', ...proAnalyzer, analyzer.listCharges);
router.get('/:marketplace/analyzer/projects', ...proAnalyzer, analyzer.listProjects);
router.post('/:marketplace/analyzer/projects', ...proAnalyzer, analyzer.createProject);
router.get('/:marketplace/analyzer/projects/:id', ...proAnalyzer, analyzer.getProject);
router.put('/:marketplace/analyzer/projects/:id', ...proAnalyzer, analyzer.updateProject);
router.delete('/:marketplace/analyzer/projects/:id', ...proAnalyzer, analyzer.deleteProject);
router.post('/:marketplace/analyzer/projects/:id/refresh', ...proAnalyzer, analyzer.refreshProject);
router.get('/:marketplace/analyzer/projects/:id/content.xlsx', ...proAnalyzer, analyzer.contentXlsx);

router.get('/:marketplace/orders', m.requireClient, m.requireActive, m.getOrders);
router.get('/:marketplace/orders/:id', m.requireClient, m.requireActive, m.getOrder);

router.get('/:marketplace/wallet', m.requireClient, m.requireActive, m.getWallet);
router.post('/:marketplace/wallet/paypal/create', m.requireClient, m.requireActive, m.createPaypalTopup);
router.post('/:marketplace/wallet/paypal/capture', m.requireClient, m.capturePaypalTopup); // never lose an approved payment
router.post('/:marketplace/wallet/razorpay/create', m.requireClient, m.requireActive, m.createRazorpayTopup);
router.post('/:marketplace/wallet/razorpay/verify', m.requireClient, m.verifyRazorpayTopup); // never lose a paid top-up

router.get('/:marketplace/dashboard', m.requireClient, m.requireActive, m.getDashboard);
router.get('/:marketplace/transactions', m.requireClient, m.requireActive, m.getTransactions);
router.get('/:marketplace/profile', m.requireClient, m.requireActive, m.getProfile);
router.put('/:marketplace/profile', m.requireClient, m.requireActive, m.updateProfile);
router.put('/:marketplace/profile/password', authLimiter, m.requireClient, m.requireActive, m.changePassword);

router.get('/:marketplace/notifications', m.requireClient, m.getNotifications);
router.post('/:marketplace/notifications/read', m.requireClient, m.markNotificationsRead);

module.exports = router;
