import { IsInt, Max, Min } from 'class-validator';

export class ChangePriceDto {
  @IsInt()
  @Min(1)
  @Max(100_000_000)
  priceCents: number;
}
