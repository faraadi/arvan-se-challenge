import { Inject, Injectable } from '@nestjs/common'

import { AppException } from '@/lib/utils/app.exception'
import { RegionsService } from '@/app/catalog/regions/providers/regions.service'
import { ProductsRepository } from '@/app/catalog/products/providers/products.repository'

import type {
	ProductBundleLineView,
	ProductView,
	ProductWithBundle,
} from '@/app/catalog/products/types/product.types'

/** Explicit field mapping keeps the ORM row out of the public service shape. */
function toProductView(product: ProductWithBundle): ProductView {
	const resources: ProductBundleLineView[] = product.resources.map(line => ({
		resourceId: line.resourceId,
		quantityPerUnit: line.quantityPerUnit,
	}))

	return {
		id: product.id,
		sku: product.sku,
		name: product.name,
		isActive: product.isActive,
		increment: product.increment,
		maxPerRequest: product.maxPerRequest,
		resources,
	}
}

@Injectable()
export class ProductsService {
	constructor(
		@Inject(ProductsRepository) private readonly products: ProductsRepository,
		@Inject(RegionsService) private readonly regions: RegionsService,
	) {}

	/** Active products offered in the region, with bundles preloaded. */
	async listProducts(regionCode: string): Promise<ProductView[]> {
		const region = await this.regions.getRegionByCode(regionCode)
		const products = await this.products.findActiveByRegion(region.id)

		return products.map(product => toProductView(product))
	}

	/**
	 * Loads a product by SKU regardless of its active flag: submit needs the
	 * inactive row to distinguish `PRODUCT_INACTIVE` from `UNKNOWN_PRODUCT`.
	 */
	async getProductWithBundle(sku: string): Promise<ProductView> {
		const product = await this.products.findBySku(sku)

		if (product === null) {
			throw new AppException('UNKNOWN_PRODUCT')
		}

		return toProductView(product)
	}
}
