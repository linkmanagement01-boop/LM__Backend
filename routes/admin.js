const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const adminController = require('../controllers/adminController');
const marketplaceAdminController = require('../controllers/marketplaceAdminController');
const adminSitesController = require('../controllers/adminSitesController');
const managerController = require('../controllers/managerController');
const adminReportController = require('../controllers/adminReportController');
const siteTrafficController = require('../controllers/siteTrafficController');
const { authenticate, authorize } = require('../middleware/auth');

// Ensure profile upload directory exists
const profileUploadDir = path.join(__dirname, '../uploads/profiles');
if (!fs.existsSync(profileUploadDir)) {
    fs.mkdirSync(profileUploadDir, { recursive: true });
}

// Profile image upload config
const profileStorage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, profileUploadDir),
    filename: (req, file, cb) => cb(null, `admin-${req.user.id}-${Date.now()}${path.extname(file.originalname)}`)
});
const profileUpload = multer({ storage: profileStorage, limits: { fileSize: 2 * 1024 * 1024 } });

// ==================== WALLET & INVOICE MANAGEMENT (Shared: Admin & Accountant) ====================
const walletAuth = [authenticate, authorize('Admin', 'Accountant')];
router.get('/bloggers-stats', ...walletAuth, adminController.getBloggerStats);
router.get('/wallet/bloggers', ...walletAuth, adminController.getBloggersWallets);
router.get('/wallet/payment-history', ...walletAuth, adminController.getPaymentHistory);
router.get('/wallet/withdrawal-requests', ...walletAuth, adminController.getWithdrawalRequests);
router.get('/wallet/withdrawal-requests/:id', ...walletAuth, adminController.getWithdrawalRequestDetail);
router.put('/wallet/withdrawal-requests/:id/approve', ...walletAuth, adminController.approveWithdrawal);
router.put('/wallet/withdrawal-requests/:id/reject', ...walletAuth, adminController.rejectWithdrawal);
router.get('/wallet/invoices/:id', ...walletAuth, adminController.getInvoiceDetail);
router.get('/wallet/invoices/:id/pdf', ...walletAuth, adminController.downloadInvoicePdf);
router.post('/wallet/recalculate/:userId', ...walletAuth, adminController.recalculateWallet);

// All other routes require securely strict Admin role
router.use(authenticate, authorize('Admin'));

// ==================== FINANCIAL REPORTS ====================
router.get('/reports/financial', adminReportController.getFinancialReport);

// ==================== ORDERS MANAGEMENT (reuse manager functions) ====================
router.get('/orders', managerController.getOrders);
router.get('/client-orders', managerController.getClientOrders);
router.get('/client-orders/waiting-counts', managerController.getClientOrderWaitingCounts);
router.get('/client-orders/:id', managerController.getClientOrderDetails); // read-only view (LinkBrain Orders)
router.put('/client-orders/:id/reassign', managerController.reassignClientOrder);
router.get('/orders/:id/details', managerController.getOrderDetails);
router.patch('/orders/:id', managerController.updateOrder);
router.get('/rejected-orders', managerController.getRejectedOrders);
router.get('/rejected-orders/writers', managerController.getRejectedWriterOrders);

// ==================== USER MANAGEMENT ====================
router.get('/users', adminController.getAllUsers);
router.post('/users', adminController.createUser);
router.put('/users/:id', adminController.updateUser);
router.delete('/users/:id', adminController.deleteUser);
router.put('/users/:id/reset-password', adminController.resetUserPassword);
router.put('/users/:id/change-password', adminController.changeUserPassword);
router.get('/users/:id/permissions', adminController.getUserPermissions);
router.put('/users/:id/permissions', adminController.updateUserPermissions);
router.post('/users/:id/impersonate', adminController.impersonateUser);

// ==================== CLIENT WALLET MANAGEMENT ====================
router.post('/users/:id/wallet/add', adminController.addManualWalletBalance);
router.post('/users/:id/wallet/withdraw', adminController.withdrawManualWalletBalance);

// ==================== BLOGGER PERFORMANCE ====================
// Bloggers clean-up: every matching id, bulk deactivate, bulk safe delete (before the /bloggers/:id routes)
router.get('/bloggers/ids', adminController.getBloggerIds);
router.post('/bloggers/bulk-status', adminController.bulkBloggerStatus);
router.post('/bloggers/bulk-delete', adminController.bulkDeleteBloggers);
router.get('/bloggers/:id/performance', adminController.getBloggerPerformance);
router.delete('/bloggers/:id', adminController.deleteBlogger);
router.get('/bloggers/:id/delete-blockers', adminController.getBloggerDeleteBlockers);

// ==================== WEBSITE MANAGEMENT ====================
router.get('/websites', adminController.getAllWebsites);
router.post('/websites', adminController.createWebsite);
router.post('/websites/upload', adminController.upload.single('file'), adminController.uploadWebsitesCSV);
router.get('/websites/:id', adminController.getWebsiteById);
router.get('/websites/:id/price-history', adminController.getWebsitePriceHistory); // site price change log
router.put('/websites/:id', adminController.updateWebsite);
router.delete('/websites/:id', adminController.deleteWebsite);

// ==================== SITES EXCEL MANAGEMENT ====================
router.get('/sites/download-format', adminController.downloadSiteFormat);
router.post('/sites/upload-excel', adminController.upload.single('file'), adminController.uploadSitesExcel);
router.post('/sites/upload-excel-preview', adminController.upload.single('file'), adminController.previewSitesExcel);
router.post('/sites/upload-excel-confirm', adminController.confirmSitesExcel);

// ==================== STATISTICS ====================
router.get('/stats', adminController.getStatistics);
router.get('/dashboard/overview', adminController.getDashboardOverview);

// ==================== TASKS (Read-only for admin overview) ====================
router.get('/tasks', adminController.getAllTasks);

// ==================== WITHDRAWALS (Read-only for admin overview) ====================
router.get('/withdrawals', adminController.getAllWithdrawals);

// ==================== PRICE CHARTS MANAGEMENT ====================
router.get('/price-charts', adminController.getAllPriceCharts);
router.post('/price-charts', adminController.createPriceChart);
router.put('/price-charts/:id', adminController.updatePriceChart);
router.delete('/price-charts/:id', adminController.deletePriceChart);

// Wallet endpoints lifted above strict Admin block

// ==================== CREATE ACCOUNT FROM SITES ====================
router.get('/sites/pending-accounts', adminController.getSitesForAccountCreation);
router.post('/sites/create-accounts', adminController.createAccountsFromSites);

// ==================== PENDING BULK REQUESTS ====================
router.get('/sites/pending-bulk', adminController.getPendingBulkRequests);
router.get('/sites/pending-bulk/:id/download', adminController.downloadBulkFile);
router.put('/sites/pending-bulk/:id/accept', adminController.acceptBulkRequest);
router.put('/sites/pending-bulk/:id/reject', adminController.rejectBulkRequest);

// ==================== SITES LIST (View All Sites) ====================
router.get('/sites/list', adminController.getWebsitesList);
router.get('/sites/categories', adminController.getSiteCategories);
// Ahrefs traffic (saved by the LM Traffic Helper extension)
router.get('/sites/:id/traffic', siteTrafficController.getSiteTraffic);
router.post('/sites/:id/traffic', siteTrafficController.saveSiteTraffic);
router.post('/traffic/lookup', siteTrafficController.lookupTraffic); // Traffic Lookup tool – nothing saved
router.post('/contact-finder/check', require('../controllers/contactFinderController').checkDomain); // Contact Finder – public e-mails + social profiles, nothing saved
// Suggestions page (status rules after Ahrefs checks)
router.get('/sites/traffic-suggestions', siteTrafficController.getTrafficSuggestions);
router.get('/sites/traffic-queue', siteTrafficController.getTrafficQueue);
router.get('/sites/traffic-suggestions/counts', siteTrafficController.getTrafficSuggestionCounts);
router.post('/sites/:id/traffic-decision', siteTrafficController.decideTrafficSuggestion);
// Marketplace pricing (editable price rules per marketplace)
router.get('/marketplace/pricing', marketplaceAdminController.getPricing);
router.put('/marketplace/pricing', marketplaceAdminController.updatePricing);
// Marketplace clients: plans (Free / Pro) + the free sites list
router.get('/marketplace/clients', marketplaceAdminController.getClients);
router.get('/marketplace/clients/:id/plan', marketplaceAdminController.getClientPlan);
router.post('/marketplace/clients/:id/grant-pro', marketplaceAdminController.grantClientPro);
router.post('/marketplace/clients/:id/wallet-credit', marketplaceAdminController.addClientWalletCredit);
router.post('/marketplace/clients/:id/reactivate', marketplaceAdminController.reactivateClient);
router.get('/marketplace/free-sites', marketplaceAdminController.getFreeSites);
router.put('/marketplace/free-sites', marketplaceAdminController.updateFreeSites);
router.get('/marketplace/payment-settings', marketplaceAdminController.getPaymentSettings);
router.put('/marketplace/payment-settings', marketplaceAdminController.updatePaymentSettings);
// Marketplace outreach requests (clients asking for sites we don't have)
// Marketplace SEO Audits (clients' full audits: who, how paid, real API cost) + the audit price
const adminAnalyzer = require('../controllers/adminAnalyzerController');
router.get('/marketplace/audits', adminAnalyzer.listAudits);
router.put('/marketplace/audit-price', adminAnalyzer.updatePrice);

const marketplaceOutreach = require('../controllers/marketplaceOutreachController');
router.get('/marketplace/outreach', marketplaceOutreach.listRequests);
router.get('/marketplace/outreach/members', marketplaceOutreach.listMembers);
router.put('/marketplace/outreach/:id', marketplaceOutreach.updateStatus);
router.put('/marketplace/outreach/:id/assign', marketplaceOutreach.assignRequest);
router.put('/marketplace/outreach/:id/details', marketplaceOutreach.saveDetailsStaff);
router.post('/marketplace/outreach/:id/approve', marketplaceOutreach.approveRequest);
router.post('/marketplace/outreach/:id/send-back', marketplaceOutreach.sendBack);
router.get('/sites/deleted-list', adminController.getDeletedWebsitesList);
router.put('/sites/:id/delete', adminController.deleteWebsite);
router.put('/sites/:id/restore', adminController.restoreWebsite);

// ==================== CAREERS MANAGEMENT ====================
router.get('/careers', adminController.getCareers);
router.post('/careers', adminController.createCareer);
router.get('/careers/:id', adminController.getCareerById);
router.put('/careers/:id', adminController.updateCareer);
router.delete('/careers/:id', adminController.deleteCareer);

// ==================== FAQs MANAGEMENT ====================
router.get('/faqs', adminController.getFaqs);
router.post('/faqs', adminController.createFaq);
router.get('/faqs/:id', adminController.getFaqById);
router.put('/faqs/:id', adminController.updateFaq);
router.delete('/faqs/:id', adminController.deleteFaq);

// ==================== VIDEOS MANAGEMENT ====================
router.get('/videos', adminController.getVideos);
router.post('/videos', adminController.createVideo);
router.get('/videos/:id', adminController.getVideoById);
router.put('/videos/:id', adminController.updateVideo);
router.delete('/videos/:id', adminController.deleteVideo);

// ==================== COUNTRIES MANAGEMENT ====================
router.get('/countries', adminController.getCountries);
router.post('/countries', adminController.createCountry);
router.get('/countries/:id', adminController.getCountryById);
router.put('/countries/:id', adminController.updateCountry);
router.delete('/countries/:id', adminController.deleteCountry);

// ==================== LINK INSPECTION ====================
router.get('/sites/link-completed', adminSitesController.getCompletedLinks);
router.post('/sites/check-link-status', adminSitesController.checkLinkStatus);
router.post('/sites/bulk-check', adminSitesController.startBulkCheck);
router.get('/sites/bulk-check-status', adminSitesController.getBulkCheckStatus);
router.post('/sites/stop-bulk-check', adminSitesController.stopBulkCheck);

// ==================== PROFILE MANAGEMENT ====================
router.get('/profile', adminController.getProfile);
router.put('/profile', adminController.updateProfile);
router.post('/profile/image', profileUpload.single('profile_image'), adminController.uploadProfileImage);

// Client Analyzer (client URL → metrics, competitors, link gap, link plan → outreach / order)
const clientAnalyzer = require('../controllers/clientAnalyzerController');
router.get('/client-analyzer/config', clientAnalyzer.getConfig);
router.get('/client-analyzer/teams', clientAnalyzer.getTeams);
router.get('/client-analyzer/projects', clientAnalyzer.listProjects);
router.post('/client-analyzer/projects', clientAnalyzer.createProject);
router.get('/client-analyzer/projects/:id', clientAnalyzer.getProjectDetail);
router.put('/client-analyzer/projects/:id', clientAnalyzer.updateProject);
router.delete('/client-analyzer/projects/:id', clientAnalyzer.deleteProject);
router.post('/client-analyzer/projects/:id/refresh', clientAnalyzer.refreshProject);
router.post('/client-analyzer/projects/:id/items', clientAnalyzer.addItems);
router.put('/client-analyzer/projects/:id/items/:itemId', clientAnalyzer.updateItem);
router.delete('/client-analyzer/projects/:id/items/:itemId', clientAnalyzer.deleteItem);
router.post('/client-analyzer/projects/:id/push-outreach', clientAnalyzer.pushToOutreach);
router.post('/client-analyzer/projects/:id/create-order', clientAnalyzer.createOrder);
router.post('/client-analyzer/projects/:id/content', clientAnalyzer.buildContent);
router.get('/client-analyzer/projects/:id/content.xlsx', clientAnalyzer.contentXlsx);
router.post('/client-analyzer/projects/:id/suggest-plan', clientAnalyzer.suggestPlan);
router.post('/client-analyzer/projects/:id/apply-plan', clientAnalyzer.applyPlan);
router.post('/client-analyzer/projects/:id/add-package', clientAnalyzer.addPackage);

// Package orders (PBN / Press Release) – deliver the report, or cancel with a refund
const packageOrders = require('../controllers/marketplacePackagesController');
router.get('/package-orders', packageOrders.listOrders);
router.put('/package-orders/:id', packageOrders.updateOrder);
router.post('/package-orders/:id/cancel', packageOrders.cancelOrder);
router.post('/package-orders/:id/send-partner', packageOrders.sendToPartner);
router.post('/package-orders/:id/import-sheet', packageOrders.importSheet);
router.get('/packages', packageOrders.allPackages);
router.put('/packages/:code', packageOrders.updatePackage);

module.exports = router;

