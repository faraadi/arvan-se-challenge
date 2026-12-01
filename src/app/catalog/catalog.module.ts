import { Module } from '@nestjs/common'

import { RegionsModule } from '@/app/catalog/regions/regions.module'
import { ProductsModule } from '@/app/catalog/products/products.module'
import { ResourcesModule } from '@/app/catalog/resources/resources.module'
import { OfferingsModule } from '@/app/catalog/offerings/offerings.module'

/**
 * Catalog parent: regions, resources, products, and offerings. The children
 * own their own tables; consumers depend on this module and inject the child
 * services re-exported here.
 */
@Module({
	imports: [RegionsModule, ResourcesModule, ProductsModule, OfferingsModule],
	exports: [RegionsModule, ResourcesModule, ProductsModule, OfferingsModule],
})
export class CatalogModule {}
