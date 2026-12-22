const express = require('express');
const router = express.Router();
const faqs = require('../utils/faqs');

/**
 * Public routes (no login) – content for the website's public pages
 */

/**
 * @route   GET /api/public/faqs
 * @desc    Active FAQs for the FAQ page, in tab (category) and display order
 * @access  Public
 */
router.get('/faqs', async (req, res, next) => {
    try {
        res.set('Cache-Control', 'public, max-age=60');
        res.json({ categories: faqs.CATEGORIES, faqs: await faqs.listActive() });
    } catch (error) {
        next(error);
    }
});

/**
 * @route   GET|POST /api/public/pr-partner/:token
 * @desc    Our press release partner's "Done" link (from the email): confirm page, then the links are read from the sheet
 * @access  Public (secret token per order)
 */
const packageOrders = require('../controllers/marketplacePackagesController');
router.get('/pr-partner/:token', packageOrders.partnerDonePage);
router.post('/pr-partner/:token', packageOrders.partnerDoneSubmit);

module.exports = router;
