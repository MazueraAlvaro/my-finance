import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { FinanceApiService } from './finance-api.service';

@Module({
  imports: [HttpModule],
  providers: [FinanceApiService],
  exports: [FinanceApiService],
})
export class FinanceApiModule {}
