import type { UserRole, UserStatus } from '@app/prisma';

/** A user as the API handles them: every column except the password hash. */
export interface UserRecord {
    id: number;
    fullName: string;
    email: string;
    phone: string;
    role: UserRole;
    status: UserStatus;
    lastLoginAt: Date | null;
    createdAt: Date;
}

export interface UserWithPasswordHash extends UserRecord {
    passwordHash: string;
}

export interface NewUser {
    fullName: string;
    email: string;
    phone: string;
    role: UserRole;
    passwordHash: string;
    status: UserStatus;
}

export interface UserChanges {
    fullName?: string;
    phone?: string;
    role?: UserRole;
    status?: UserStatus;
    passwordHash?: string;
    lastLoginAt?: Date;
}

export interface UserFilter {
    role?: UserRole;
    status?: UserStatus;
    /** Matches full name or email. */
    q?: string;
}

export interface UserWithTemporaryPassword {
    user: UserRecord;
    /** Shown to the admin once, to pass on. */
    temporaryPassword: string;
}

/**
 * What became of the welcome email that carries the temporary password. `queued` means the worker had not picked it
 * up yet, so it should arrive shortly. `failed` carries the reason, for the admin to pass the password on by hand.
 */
export type WelcomeEmailOutcome =
    | { status: 'sent' }
    | { status: 'queued' }
    | { status: 'failed'; message: string };

export interface CreatedUser extends UserWithTemporaryPassword {
    welcomeEmail: WelcomeEmailOutcome;
}

/** The public shape of a user in API responses. */
export type UserResponse = UserRecord;

export interface UserWithTemporaryPasswordResponse {
    user: UserResponse;
    temporaryPassword: string;
}

export interface CreatedUserResponse extends UserWithTemporaryPasswordResponse {
    welcomeEmail: WelcomeEmailOutcome;
}
