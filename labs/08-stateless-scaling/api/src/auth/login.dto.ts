import { IsInt, Max, Min } from 'class-validator';

export class LoginDto {
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  userId: number;
}
