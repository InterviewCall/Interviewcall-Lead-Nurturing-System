import { z } from 'zod';
import { emailSchema } from '@app/common';
import { UserRole, UserStatus } from '@app/prisma';
import { pageOf, paginationShape } from '../common/pagination.js';

const roleSchema = z.enum(UserRole);
const statusSchema = z.enum(UserStatus);
const fullName = z.string().trim().min(2).max(150);
const phone = z
    .string()
    .trim()
    .regex(/^\+?[0-9][0-9\s()-]{5,48}$/, 'must be a valid phone number');

export const createUserSchema = z
    .object({ fullName, email: emailSchema, phone, role: roleSchema })
    .strict();

export const updateUserSchema = z
    .object({
        fullName: fullName.optional(),
        phone: phone.optional(),
        role: roleSchema.optional(),
    })
    .strict();

export const listUsersQuerySchema = z
    .object({
        ...paginationShape,
        role: roleSchema.optional(),
        status: statusSchema.optional(),
        q: z
            .string()
            .trim()
            .max(100)
            .optional()
            .describe('Matches name or email'),
    })
    .strict();

// --- Response shapes. These document the API; they are not run against responses. ---

const dateTime = z.string().meta({ format: 'date-time' });

export const userResponseSchema = z.object({
    id: z.number().int(),
    fullName: z.string(),
    email: z.string(),
    phone: z.string(),
    role: roleSchema,
    status: statusSchema,
    lastLoginAt: dateTime.nullable(),
    createdAt: dateTime,
});

export const userPageResponseSchema = pageOf(userResponseSchema);

export const userWithTemporaryPasswordResponseSchema = z.object({
    user: userResponseSchema,
    temporaryPassword: z
        .string()
        .describe(
            'Shown once. The user must change it at first sign-in. Share it over a private channel.',
        ),
});

export const createdUserResponseSchema = userWithTemporaryPasswordResponseSchema.extend({
    welcomeEmail: z
        .discriminatedUnion('status', [
            z.object({ status: z.literal('sent') }),
            z.object({ status: z.literal('queued') }),
            z.object({ status: z.literal('failed'), message: z.string() }),
        ])
        .describe(
            'The email that carries the temporary password to the new user. queued: not picked up yet, it should arrive shortly. failed: pass the password on yourself.',
        ),
});
