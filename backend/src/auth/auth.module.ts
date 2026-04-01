import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { TokenService } from './token.service';
import { AuthGuard } from './auth.guard';
import { IngestGuard } from './ingest.guard';

@Module({
  controllers: [AuthController],
  providers: [TokenService, AuthGuard, IngestGuard],
  exports: [TokenService, AuthGuard, IngestGuard],
})
export class AuthModule {}

