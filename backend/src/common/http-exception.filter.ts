import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const isHttp = exception instanceof HttpException;
    const status = isHttp ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const exceptionBody = isHttp ? exception.getResponse() : null;

    let message: string | string[] = 'Internal server error';
    if (typeof exceptionBody === 'string') {
      message = exceptionBody;
    } else if (exceptionBody && typeof exceptionBody === 'object') {
      const maybeMessage = (exceptionBody as { message?: string | string[] }).message;
      if (maybeMessage) {
        message = maybeMessage;
      }
    }

    response.status(status).json({
      statusCode: status,
      error: isHttp ? (exception as HttpException).name : 'InternalServerError',
      message,
      path: request.url,
      timestamp: new Date().toISOString(),
    });
  }
}

