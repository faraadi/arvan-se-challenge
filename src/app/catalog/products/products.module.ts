import { Module } from '@nestjs/common'

import { RegionsModule } from '@/app/catalog/regions/regions.module'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { ProductsRepository } from '@/app/catalog/products/providers/products.repository'

@Module({
	imports: [RegionsModule],
	providers: [ProductsService, ProductsRepository],
	exports: [ProductsService],
})
export class ProductsModule {}
