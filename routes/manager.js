const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const managerController = require('../controllers/managerController');
const adminSitesController = require('../controllers/adminSitesController');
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
    filename: (req, file, cb) => cb(null, `manager-${req.user.id}-${Date.now()}${path.extname(file.originalname)}`)
});
const profileUpload = multer({ storage: profileStorage, limits: { fileSize: 2 * 1024 * 1024 } });

// All routes require Manager role
router.use(authenticate, authorize('Manager'));

// ==================== DASHBOARD ====================
router.get('/dashboard', managerController.getDashboardStats);

// ==================== TEAM MEMBER LOOKUP ====================
router.get('/team-members', managerController.getTeamMembers);
router.get('/writers', managerController.getWriters);
router.get('/bloggers', managerController.getBloggers);

// ==================== TASK MANAGEMENT ====================
router.get('/tasks', managerController.getTasks);
router.get('/tasks/:id', managerController.getTaskById);

// ==================== ORDER MANAGEMENT ====================
// Get all orders with full data
router.get('/orders', managerController.getOrders);
// Get order details with full workflow
router.get('/orders/:id/details', managerController.getOrderDetails);
// Update an order
router.patch('/orders/:id', managerController.updateOrder);
// Delete an order permanently
router.delete('/orders/:id', managerController.deleteOrder);
// Get pending orders from bloggers
router.get('/pending-from-bloggers', managerController.getPendingFromBloggers);
// Get pending orders from teams
router.get('/pending-from-teams', managerController.getPendingFromTeams);
// Get pending orders from writers
router.get('/pending-from-writers', managerController.getPendingFromWriters);
// Get rejected orders
router.get('/rejected-orders', managerController.getRejectedOrders);
// Get orders rejected by writers
router.get('/rejected-orders/writers', managerController.getRejectedWriterOrders);
// Sidebar number: rejections since this manager last opened the list; opening the list clears it
router.get('/rejected-orders/new-counts', managerController.getRejectedNewCounts);
router.post('/rejected-orders/seen', managerController.markRejectedSeen);

// WORKFLOW STEP 1: Create Order and push to Team
router.post('/orders', managerController.createOrder);
// SUPER WORKFLOW: Create order and push directly to Writer or Blogger (bypass steps)
router.post('/orders/create/chain', managerController.createOrderChain);
router.patch('/tasks/:id/assign-team', managerController.assignToTeam);

// WORKFLOW STEP 2: Approve/Reject Team submission
router.patch('/tasks/:id/approve-team', managerController.approveTeamSubmission);
router.patch('/tasks/:id/reject-team', managerController.rejectTeamSubmission);

// WORKFLOW STEP 3: Approve Team submission and assign to Writer
router.patch('/tasks/:id/assign', managerController.assignToWriter);

// Approval 2: Content approval
router.patch('/tasks/:id/approve-content', managerController.approveContent);
router.patch('/tasks/:id/return-to-writer', managerController.returnToWriter);
router.patch('/tasks/:id/reject-writer', managerController.rejectWriterSubmission);

// WORKFLOW STEP 5: Push to Bloggers (auto-routes to site owners)
router.post('/tasks/:id/push-to-bloggers', managerController.pushToBloggers);

// Approval 3: Final verification
router.patch('/tasks/:id/finalize', managerController.finalizeTask);

// Rejection
router.patch('/tasks/:id/reject', managerController.rejectTask);

// ==================== WITHDRAWAL MANAGEMENT ====================
router.get('/withdrawals', managerController.getWithdrawals);
router.patch('/withdrawals/:id/approve', managerController.approveWithdrawal);
router.patch('/withdrawals/:id/reject', managerController.rejectWithdrawal);

// ==================== WEBSITES/SITES MANAGEMENT ====================
router.get('/websites', managerController.getWebsites);
router.get('/websites/categories', managerController.getSiteCategories);
// Ahrefs traffic (saved by the LM Traffic Helper extension)
router.get('/sites/:id/traffic', siteTrafficController.getSiteTraffic);
router.post('/sites/:id/traffic', siteTrafficController.saveSiteTraffic);
// Suggestions page (status rules after Ahrefs checks)
router.get('/sites/traffic-suggestions', siteTrafficController.getTrafficSuggestions);
router.get('/sites/traffic-queue', siteTrafficController.getTrafficQueue);
router.get('/sites/traffic-suggestions/counts', siteTrafficController.getTrafficSuggestionCounts);
router.post('/sites/:id/traffic-decision', siteTrafficController.decideTrafficSuggestion);

// ==================== PROFILE MANAGEMENT ====================
router.get('/profile', managerController.getProfile);
router.put('/profile', managerController.updateProfile);
router.post('/profile/image', profileUpload.single('profile_image'), managerController.uploadProfileImage);

// ==================== BLOGGER SUBMISSION WORKFLOW ====================
// Get blogger submission detail for review (Screenshot 3)
router.get('/blogger-submissions/:id', managerController.getBloggerSubmissionDetail);
// Finalize blogger submission - mark complete and credit blogger
router.post('/blogger-submissions/:id/finalize', managerController.finalizeFromBlogger);
// Reject blogger submission - send back to blogger with reason
router.post('/blogger-submissions/:id/reject', managerController.rejectBloggerSubmission);

// ==================== CLIENT ORDER MANAGEMENT ====================
// Get all client orders pending review
router.get('/client-orders', managerController.getClientOrders);
// Get client order details
router.get('/client-orders/waiting-counts', managerController.getClientOrderWaitingCounts);
router.get('/client-orders/:id', managerController.getClientOrderDetails);
// Update client order details (manager can edit before pushing)
router.put('/client-orders/:id', managerController.updateClientOrder);
router.post('/client-orders/:id/reject', managerController.rejectClientOrder);
// Push client order to blogger (converts to normal order flow)
router.post('/client-orders/:id/push-to-blogger', managerController.pushClientOrderToBlogger);

// Marketplace outreach requests (clients asking for sites we don't have) – same view as admin
const marketplaceOutreach = require('../controllers/marketplaceOutreachController');
router.get('/marketplace/outreach', marketplaceOutreach.listRequests);
router.get('/marketplace/outreach/members', marketplaceOutreach.listMembers);
router.put('/marketplace/outreach/:id', marketplaceOutreach.updateStatus);
router.put('/marketplace/outreach/:id/assign', marketplaceOutreach.assignRequest);
router.put('/marketplace/outreach/:id/details', marketplaceOutreach.saveDetailsStaff);
router.post('/marketplace/outreach/:id/approve', marketplaceOutreach.approveRequest);
router.post('/marketplace/outreach/:id/send-back', marketplaceOutreach.sendBack);
// Send client order to writer
router.post('/client-orders/:id/send-to-writer', managerController.sendClientOrderToWriter);

// ==================== LINK COMPLETED (Admin parity) ====================
router.get('/sites/link-completed', adminSitesController.getCompletedLinks);
router.post('/sites/check-link-status', adminSitesController.checkLinkStatus);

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

module.exports = router;

