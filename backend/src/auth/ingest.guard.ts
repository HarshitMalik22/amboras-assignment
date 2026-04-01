import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Request } from 'express';

@Injectable()
export class IngestGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const configuredKey = process.env.INTERNAL_INGEST_API_KEY?.trim();
    const allowInsecureDev =
      process.env.ALLOW_UNSECURED_INGEST_IN_DEV === 'true' &&
      process.env.NODE_ENV !== 'production';

    if (!configuredKey) {
      if (allowInsecureDev) {
        return true;
      }
      throw new ForbiddenException(
        'INTERNAL_INGEST_API_KEY is required (or set ALLOW_UNSECURED_INGEST_IN_DEV=true for local development)',
      );
    }

    const incoming = req.headers['x-ingest-key'];
    const ingestKey = Array.isArray(incoming) ? incoming[0] : incoming;
    if (!ingestKey || ingestKey !== configuredKey) {
      throw new ForbiddenException('Invalid ingestion key');
    }
    return true;
  }
}
