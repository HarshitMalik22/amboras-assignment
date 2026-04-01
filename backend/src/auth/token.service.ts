import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { AuthPayload } from './auth.types';

const TOKEN_PREFIX = 'amb.v1';

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function fromBase64url(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

@Injectable()
export class TokenService {
  private get secret(): string {
    return process.env.AUTH_JWT_SECRET || 'dev-only-secret-change-me';
  }

  sign(payload: Omit<AuthPayload, 'iat' | 'exp'>, ttlSeconds = 60 * 60 * 8): string {
    const now = Math.floor(Date.now() / 1000);
    const fullPayload: AuthPayload = {
      ...payload,
      iat: now,
      exp: now + ttlSeconds,
    };

    const encodedPayload = base64url(JSON.stringify(fullPayload));
    const signature = this.signRaw(encodedPayload);
    return `${TOKEN_PREFIX}.${encodedPayload}.${signature}`;
  }

  verify(token: string): AuthPayload {
    const parts = token.split('.');
    if (parts.length !== 4) {
      throw new UnauthorizedException('Invalid token');
    }
    const [prefixPartA, prefixPartB, encodedPayload, signature] = parts;
    const prefix = `${prefixPartA}.${prefixPartB}`;
    if (!encodedPayload || !signature || prefix !== TOKEN_PREFIX) {
      throw new UnauthorizedException('Invalid token');
    }

    const expected = this.signRaw(encodedPayload);
    const isValid =
      expected.length === signature.length &&
      timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
    if (!isValid) {
      throw new UnauthorizedException('Invalid token signature');
    }

    let payload: AuthPayload;
    try {
      payload = JSON.parse(fromBase64url(encodedPayload).toString('utf8')) as AuthPayload;
    } catch {
      throw new UnauthorizedException('Invalid token payload');
    }

    if (!payload.store_id || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      throw new UnauthorizedException('Token expired or malformed');
    }

    return payload;
  }

  private signRaw(encodedPayload: string): string {
    return createHmac('sha256', this.secret).update(encodedPayload).digest('base64url');
  }
}
