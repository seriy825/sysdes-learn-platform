import { plainToInstance, Transform } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsString, Max, Min, validateSync } from 'class-validator';

const ToNumber = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value,
  );

export class Config {
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(65535)
  METRICS_PORT: number = 9464;

  @IsIn(['fatal', 'error', 'warn', 'info', 'debug', 'silent'])
  LOG_LEVEL: string = 'info';

  @IsString()
  @IsNotEmpty()
  DB_HOST: string;

  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(65535)
  DB_PORT: number = 5432;

  @IsString()
  @IsNotEmpty()
  DB_NAME: string;

  @IsString()
  @IsNotEmpty()
  DB_USER: string;

  @IsString()
  @IsNotEmpty()
  DB_PASSWORD: string;

  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(200)
  DB_POOL_SIZE: number = 10;

  @ToNumber()
  @IsInt()
  @Min(1)
  SESSION_TTL_SECONDS: number = 24 * 60 * 60;

  @IsString()
  @IsNotEmpty()
  AVATAR_DIR: string = 'data/avatars';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = plainToInstance(Config, env, { exposeDefaultValues: true });
  const errors = validateSync(config, { skipMissingProperties: false });
  if (errors.length > 0) {
    const details = errors.flatMap((error) => Object.values(error.constraints ?? {}));
    throw new Error(`Invalid environment: ${details.join('; ')}`);
  }
  return config;
}
