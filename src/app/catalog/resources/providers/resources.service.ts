import { Inject, Injectable } from '@nestjs/common'

import { ResourcesRepository } from '@/app/catalog/resources/providers/resources.repository'

import type { ResourceView } from '@/app/catalog/resources/types/resource.types'

@Injectable()
export class ResourcesService {
	constructor(
		@Inject(ResourcesRepository) private readonly resources: ResourcesRepository,
	) {}

	listResources(): Promise<ResourceView[]> {
		return this.resources.findAll()
	}
}
