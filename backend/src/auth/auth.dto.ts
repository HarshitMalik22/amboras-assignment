import { IsEmail, IsOptional, IsString, Matches } from 'class-validator';

export class DemoLoginDto {
  @IsString()
  @Matches(/^[a-zA-Z0-9_-]{3,64}$/)
  store_id: string;

  @IsOptional()
  @IsEmail()
  owner_email?: string;
}

