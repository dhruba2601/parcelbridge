import { Request, Response, NextFunction } from 'express';
import { CourierPartner } from '../types';
import { authenticatePartnerWebhook } from '../services/integrationService';

export interface AuthenticatedWebhookRequest extends Request {
  courierPartner?: CourierPartner;
  rawBody?: string;
}

export async function verifyPartnerWebhook(
  req: AuthenticatedWebhookRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const partnerCode = req.header('X-Partner-Code') || (typeof req.body?.partnerCode === 'string' ? req.body.partnerCode : '');
    const timestamp = req.header('X-ParcelBridge-Timestamp');
    const signature = req.header('X-ParcelBridge-Signature');

    if (!partnerCode || !timestamp || !signature) {
      res.status(401).json({
        error: 'Missing webhook authentication headers (X-Partner-Code, X-ParcelBridge-Timestamp, X-ParcelBridge-Signature)',
        code: 'WEBHOOK_AUTH_MISSING',
      });
      return;
    }

    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const partner = await authenticatePartnerWebhook(partnerCode, timestamp, rawBody, signature);
    req.courierPartner = partner;
    next();
  } catch (err) {
    next(err);
  }
}
