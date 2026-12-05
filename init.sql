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