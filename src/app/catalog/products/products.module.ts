import { Module } from '@nestjs/common'

import { RegionsModule } from '@/app/catalog/regions/regions.module'
import { ProductsService } from '@/app/catalog/products/providers/products.service'
import { ProductsRepository } from '@/app/catalog/products/providers/products.repository'
import { ProductsController } from '@/app/catalog/products/controllers/products.controller'

@Module({
	controllers: [ProductsController],
	imports: [RegionsModule],
	providers: [ProductsService, ProductsRepository],
	exports: [ProductsService],
})
export class ProductsModule {}
