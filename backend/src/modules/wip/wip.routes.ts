import { Router } from 'express';
import { authenticate, requireRole } from '../../core/middlewares/auth.middleware';
import multer from 'multer';

const upload = multer({ storage: multer.memoryStorage() });
import {
  createWip,
  getWips,
  getWipById,
  updateWip,
  deleteWip,
  uploadWipExcel
} from './wip.controller';

const router = Router();

router.use(authenticate);

import { exportWipExcel } from './wip.export';

const allRoles = ['Admin', 'Site Manager', 'Site Engineer', 'Project Manager', 'Project Director', 'Store Manager', 'System Admin', 'Contractor'];

router.post('/upload', requireRole(allRoles), upload.array('files'), uploadWipExcel);
router.get('/export/template', exportWipExcel);

router.route('/')
  .get(getWips)
  .post(requireRole(allRoles), upload.single('file'), createWip);

router.route('/:id')
  .get(getWipById)
  .put(requireRole(allRoles), upload.single('file'), updateWip)
  .delete(requireRole(['Admin', 'Site Manager']), deleteWip);

export default router;
