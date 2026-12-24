import { Router } from 'express';
import { requireRole } from '../middleware/requireRole.js';
import { kycZipHandler, masterReportHandler } from './superAdmin.js';

// Downloads shared by Super Admin (every client) and Payroll Leads (their allocated clients only).
// The handlers enforce the client scope; see reportClientScope in superAdmin.js.
const router = Router();

router.use(requireRole(['SUPER_ADMIN', 'PAYROLL_LEAD']));

// GET /api/reports/master-report?client_id=
router.get('/master-report', masterReportHandler);

// GET /api/reports/clients/:id/kyc-zip?employee_id=
router.get('/clients/:id/kyc-zip', kycZipHandler);

export default router;
