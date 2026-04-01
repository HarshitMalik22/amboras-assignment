import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { TokenService } from './token.service';
import { AuthPayload } from './auth.types';

export interface RequestWithAuth {
  headers: Record<string, string | string[] | undefined>;
  user?: AuthPayload;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly tokenService: TokenService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<RequestWithAuth>();
    const token = this.extractBearerToken(req.headers);
    if (!token) {
      throw new UnauthorizedException('Missing bearer token');
    }
    req.user = this.tokenService.verify(token);
    return true;
  }

  private extractBearerToken(headers: Record<string, string | string[] | undefined>): string | null {
    const raw = headers.authorization;
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (!header) return null;
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
    return token;
  }
}
