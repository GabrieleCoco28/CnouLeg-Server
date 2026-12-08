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
        [hash_password] VARCHAR(128) NOT NULL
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
