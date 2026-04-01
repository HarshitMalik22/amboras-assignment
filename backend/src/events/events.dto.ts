import {
  ArrayMaxSize,
  ArrayMinSize,
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsArray,
  ValidateNested,
  IsEnum,
  IsDateString,
} from 'class-validator';
import { Type } from 'class-transformer';

export class EventDataDto {
  @IsOptional()
  @IsString()
  product_id?: string;

  @IsOptional()
  @IsNumber()
  amount?: number;

  @IsOptional()
  @IsString()
  currency?: string;
}

export class IngestEventDto {
  @IsString()
  @IsNotEmpty()
  event_id: string;

  @IsString()
  @IsNotEmpty()
  store_id: string;

  @IsEnum(['page_view', 'add_to_cart', 'remove_from_cart', 'checkout_started', 'purchase'])
  event_type: string;

  @IsOptional()
  @IsDateString()
  timestamp?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => EventDataDto)
  data?: EventDataDto;
}

export class IngestBatchDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => IngestEventDto)
  events: IngestEventDto[];
}
