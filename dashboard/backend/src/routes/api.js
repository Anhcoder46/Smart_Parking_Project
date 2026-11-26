import { Router } from 'express';
import { getActivityLogs } from '../controllers/activityLogsController.js';
import { getDashboard } from '../controllers/dashboardController.js';
import { controlBarrier, getBarrierStatus, getLiveGateState } from '../controllers/gateController.js';
import { requireAdmin } from '../middleware/requireAdmin.js';

export const apiRouter = Router();

apiRouter.use(requireAdmin);
apiRouter.get('/dashboard', getDashboard);
apiRouter.get('/gate/live-state', getLiveGateState);
apiRouter.get('/gate/barrier-status', getBarrierStatus);
apiRouter.post('/gate/barrier-command', controlBarrier);
apiRouter.get('/activity-logs', getActivityLogs);
