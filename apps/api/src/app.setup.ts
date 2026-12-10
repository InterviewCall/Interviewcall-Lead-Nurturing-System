import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { originCheck } from './common/http/origin-check.js';
import type { AppConfig } from './config/types/app-config.types.js';

export const API_PREFIX = 'api/v1';

/** Everything main.ts and the e2e tests must share, so tests run the real pipeline. */
export function configureApp(
    app: NestExpressApplication,
    config: AppConfig,
): void {
    if (config.trustProxyHops > 0)
        app.set('trust proxy', config.trustProxyHops);

    // The frontend calls this API from its own origin, with the session cookie. Only the origins
    // listed in ALLOWED_ORIGINS may do that; any other origin gets no CORS headers, so the
    // browser refuses to hand it the response.
    app.enableCors({
        origin: config.allowedOrigins,
        credentials: true,
        methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE'],
        allowedHeaders: ['Content-Type', 'Accept'],
        // So the UI can name the error file the server chose.
        exposedHeaders: ['Content-Disposition'],
        maxAge: 600,
    });

    // The Swagger UI needs inline scripts; the JSON API does not care about CSP.
    app.use(
        helmet({
            contentSecurityPolicy: config.swaggerEnabled ? false : undefined,
        }),
    );
    app.use(cookieParser());
    // Amazon SNS posts its JSON as text/plain, which the default parsers leave alone.
    app.useBodyParser('text', { type: 'text/plain', limit: '256kb' });
    app.use(
        originCheck(config.allowedOrigins, [
            `/${API_PREFIX}/webhooks/`,
            `/${API_PREFIX}/u/`,
        ]),
    );

    app.setGlobalPrefix(API_PREFIX);
    app.enableShutdownHooks();
}

export function setupSwagger(
    app: NestExpressApplication,
    config: AppConfig,
): void {
    if (!config.swaggerEnabled) return;

    const document = SwaggerModule.createDocument(
        app,
        new DocumentBuilder()
            .setTitle('Lead Nurturing System API')
            .setVersion('1.0')
            .addCookieAuth(config.cookie.name)
            .build(),
    );
    SwaggerModule.setup('api/docs', app, document, {
        jsonDocumentUrl: 'api/docs-json',
    });
}
