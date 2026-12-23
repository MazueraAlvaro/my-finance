import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { FinanceApiService } from './finance-api.service';

@Module({
  // Axios waits forever by default, and registrations queue behind each other.
  imports: [HttpModule.register({ timeout: 15000 })],
  providers: [FinanceApiService],
  exports: [FinanceApiService],
})
export class FinanceApiModule {}
