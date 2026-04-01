import { Body, Controller, Get, NotFoundException, Post } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DemoLoginDto } from './auth.dto';
import { TokenService } from './token.service';

@Controller('api/v1/auth')
export class AuthController {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly tokenService: TokenService,
  ) {}

  @Get('stores')
  async listStores() {
    return this.ds.query(
      `SELECT store_id, store_name, owner_email
       FROM stores
       ORDER BY store_id ASC`,
    );
  }

  @Post('demo-login')
  async demoLogin(@Body() dto: DemoLoginDto) {
    const rows = await this.ds.query(
      `SELECT store_id, store_name, owner_email
       FROM stores
       WHERE store_id = $1
       LIMIT 1`,
      [dto.store_id],
    );

    const store = rows[0];
    if (!store) {
      throw new NotFoundException('Store not found');
    }

    const token = this.tokenService.sign({
      store_id: store.store_id,
      owner_email: store.owner_email,
    });

    return {
      token,
      tokenType: 'Bearer',
      store: {
        id: store.store_id,
        name: store.store_name,
        ownerEmail: store.owner_email,
      },
      expiresIn: 60 * 60 * 8,
    };
  }
}

