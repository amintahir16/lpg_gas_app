-- AlterEnum: add DELIVERY_GUY to Role enum for delivery team accounts
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'DELIVERY_GUY';

