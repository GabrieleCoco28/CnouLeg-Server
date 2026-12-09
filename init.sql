IF NOT EXISTS (SELECT name FROM sys.databases WHERE name = N'CnouLeg')
BEGIN
    CREATE DATABASE [CnouLeg];
END
GO

USE [CnouLeg];
GO

IF OBJECT_ID(N'dbo.users', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[users] (
        [_id] VARCHAR(50) NOT NULL PRIMARY KEY,
        [email] NVARCHAR(255) NOT NULL UNIQUE,
        [hash_password] VARCHAR(60) NOT NULL
    );
END
GO

-- Versione dei token dell'account: è dentro il JWT e authenticateToken la confronta
-- con questa. Cambiando la password viene incrementata, così i token emessi prima
-- (le altre sessioni) smettono di funzionare. Aggiunta anche ai database esistenti.
IF COL_LENGTH(N'dbo.users', N'token_version') IS NULL
BEGIN
    ALTER TABLE [dbo].[users]
        ADD [token_version] INT NOT NULL CONSTRAINT [DF_users_token_version] DEFAULT 0;
END
GO

-- Ruolo nello staff: 0 utente, 1 moderatore, 2 amministratore. È qui, con le credenziali,
-- e non nel profilo MongoDB: il campo role del profilo lo modifica l'utente stesso.
IF COL_LENGTH(N'dbo.users', N'staff_role') IS NULL
BEGIN
    ALTER TABLE [dbo].[users]
        ADD [staff_role] TINYINT NOT NULL CONSTRAINT [DF_users_staff_role] DEFAULT 0
            CONSTRAINT [CK_users_staff_role] CHECK ([staff_role] IN (0, 1, 2));
END
GO

-- Blocco dell'account: NULL se non è bloccato, altrimenti la fine del blocco in UTC
-- (9999-12-31 per un blocco definitivo). Un blocco scaduto non ha effetto.
IF COL_LENGTH(N'dbo.users', N'banned_until') IS NULL
BEGIN
    ALTER TABLE [dbo].[users]
        ADD [banned_until] DATETIME2(0) NULL,
            [ban_reason] NVARCHAR(500) NULL;
END
GO
